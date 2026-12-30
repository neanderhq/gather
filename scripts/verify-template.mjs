// Exercise the actual production image with an owned PostgreSQL test database.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
import https from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, request } from "playwright";
import { Client } from "pg";
import { demo, fixturePages } from "./seed-fixtures.mjs";
import { startManagedEmailFixture } from "./verification/managed-email-fixture.mjs";
import { startIdentityFixture } from "./verification/identity-fixture.mjs";
const exec = promisify(execFile);
async function json(response, status=200) {
  assert.equal(response.status(), status, await response.text());
  return response.json();
}
// Someone without an account must see how to create one. Either choice must join the inviting workspace.
async function verifyInvitation(browser,origin,db,invitedBy,admin,mail) {
  const contexts=[],password="Fixture-"+randomUUID();
  async function invite(email) {
    if (mail) {
      const response = await json(await admin.post(`/api/companies/${demo.companyId}/invitations`, {data:{email,role:"editor"}}));
      assert.equal(response.emailRequested,true);
      const payload=[...mail.jobs.values()].find(job=>job.message.to===email)?.message;
      assert.match(payload?.html ?? "",/Accept invitation/);
      return payload.text.split(" ").at(-1);
    }
    // This check has no mail provider, so add the pending invitation to its disposable database.
    const token=randomBytes(32).toString("hex");
    await db.query("INSERT INTO invitations (id,company_id,email,token_hash,role,invited_by,expires_at) VALUES ($1,$2,$3,$4,'editor',$5,now()+interval '1 hour')",
      [randomUUID(),demo.companyId,email,createHash("sha256").update(token).digest("hex"),invitedBy]);
    return `${origin}/invite#token=${token}`;
  }
  async function phone() {
    const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});contexts.push(context);
    const page=await context.newPage();page.setDefaultTimeout(20000);return page;
  }
  async function assertJoined(page,workspaces) {
    await page.waitForURL(url=>url.pathname!=="/invite");
    const {companies}=await json(await page.request.get(`${origin}/api/me`));
    assert.equal(companies.length,workspaces);
    assert.equal(companies.find(company=>company.companyId===demo.companyId)?.role,"editor");
  }
  try {
    const newEmail=`invited-${randomUUID()}@pages.test`,newLink=await invite(newEmail),page=await phone();
    await page.goto(newLink);
    const join=page.getByRole("button",{name:"Create account and join",exact:true});
    await join.waitFor();
    // The invitation knows the address has no account, and the address cannot be changed.
    const address=page.getByLabel("Email address",{exact:true});
    assert.equal(await address.inputValue(),newEmail);assert.equal(await address.getAttribute("readonly"),"");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    await page.getByLabel("Your name",{exact:true}).fill("Invited test user");
    await page.getByLabel("Password (at least 12 characters)",{exact:true}).fill(password);
    await join.click();
    await assertJoined(page,1);

    const existingEmail=`existing-${randomUUID()}@pages.test`,existing=await phone();
    await json(await existing.request.post(`${origin}/api/register`,{headers:{origin},data:{name:"Existing test user",companyName:"Existing test workspace",email:existingEmail,password}}));
    await existing.context().clearCookies();
    await existing.goto(await invite(existingEmail));
    const signIn=existing.getByRole("button",{name:"Sign in and join",exact:true});await signIn.waitFor();
    assert.equal(await existing.getByLabel("Email address",{exact:true}).inputValue(),existingEmail);
    await existing.getByLabel("Password",{exact:true}).fill(password);
    await signIn.click();
    await assertJoined(existing,2);
  } finally { for(const context of contexts)await context.close(); }
}
async function main() {
  const startupOnly=process.argv[2] === "--startup-only";
  const image=process.env.NEANDER_TEMPLATE_IMAGE, database=process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
  const password=process.env.DEMO_PASSWORD, secret=process.env.BETTER_AUTH_SECRET;
  assert.ok(image && database && password && secret, "Supply the built image, disposable database and generated test credentials");
  assert.equal(process.env.DATABASE_URL,database);
  assert.ok(["127.0.0.1","localhost"].includes(new URL(database).hostname), "Use an explicitly disposable loopback database");
  const configured=new URL(process.env.NEANDER_TEMPLATE_TEST_ORIGIN || process.env.APP_URL || "http://127.0.0.1:8080");
  assert.ok(["127.0.0.1","localhost"].includes(configured.hostname));
  // The private publisher starts with a clean runner, not app CI's browser cache.
  if (!startupOnly) {
    console.info("Provisioning pinned Playwright Chromium for template verification.");
    await exec("pnpm",["exec","playwright","install","--with-deps","chromium"],{timeout:300000,maxBuffer:4*1024*1024});
  }
  const directory=await mkdtemp(join(tmpdir(),"pages-image-check-"));
  const name="pages-image-check-"+randomUUID().slice(0,12), contexts=[];
  const db=new Client({connectionString:database});await db.connect();
  let browser,proxy,scheduler,identity,mail,started=false,upstreamPort;
  const registrations=[];
  let configuredSchedule;
  async function ready() {
    if(process.platform!=="linux")upstreamPort=Number((await exec("docker",["port",name,"8080/tcp"])).stdout.trim().split(":").at(-1));
    for(let attempt=0;attempt<120;attempt++) {
      try { if((await fetch(`http://127.0.0.1:${upstreamPort}/api/health`)).ok)return; } catch {}
      await delay(500);
    }
    const logs=await exec("docker",["logs","--tail","30",name]);
    throw new Error("Gather image did not become ready: "+logs.stdout+logs.stderr);
  }
  async function seed() {
    await exec("pnpm",["db:seed"],{timeout:120000,maxBuffer:1024*1024});
  }
  try {
    // A real local TLS terminator preserves production HTTPS/cookie behavior.
    // This forwards real requests; no network faults or provider calls are made.
    const key=join(directory,"key.pem"),cert=join(directory,"cert.pem");
    await exec("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1,DNS:localhost"],{timeout:30000});
    proxy=https.createServer({key:await readFile(key),cert:await readFile(cert)},(incoming,outgoing)=>{
      const forwarded=http.request({hostname:"127.0.0.1",port:upstreamPort,path:incoming.url,method:incoming.method,headers:incoming.headers},response=>{
        outgoing.writeHead(response.statusCode || 502,response.headers);response.pipe(outgoing);
      });
      forwarded.on("error",()=>{if(!outgoing.headersSent)outgoing.writeHead(502);outgoing.end("Upstream unavailable");});
      incoming.pipe(forwarded);
    });
    await new Promise((resolve,reject)=>{proxy.once("error",reject);proxy.listen(0,"127.0.0.1",resolve);});
    const origin=`https://127.0.0.1:${proxy.address().port}`;
    const containerHost=process.platform==="darwin" ? "host.docker.internal" : "127.0.0.1";
    const scheduleGroup="neander-wiki-fixture";
    const functionArn="arn:aws:lambda:ap-south-1:111111111111:function:neander-wiki-review-fixture";
    const invokeRole="arn:aws:iam::111111111111:role/neander-wiki-invoke-fixture";
    scheduler=http.createServer(async (request,response)=>{
      try {
        const chunks=[];for await (const chunk of request) chunks.push(chunk);
        const payload=JSON.parse(Buffer.concat(chunks));
        assert.equal(request.url,"/schedules/wiki-review-reminders");
        assert.match(request.headers.authorization ?? "",/^AWS4-HMAC-SHA256 /);
        assert.equal(payload.GroupName,scheduleGroup);
        assert.equal(payload.ScheduleExpression,"rate(1 minute)");
        assert.equal(payload.Target.Arn,functionArn);
        assert.equal(payload.Target.RoleArn,invokeRole);
        assert.match(JSON.parse(payload.Target.Input).token,/^[a-f0-9]{64}$/);
        assert.ok(["POST","PUT"].includes(request.method));
        registrations.push(request.method);
        if (configuredSchedule && request.method==="POST") {
          response.writeHead(409,{"Content-Type":"application/json","x-amzn-errortype":"ConflictException"}).end('{"message":"Fixture already registered"}');
          return;
        }
        configuredSchedule=payload;
        response.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({ScheduleArn:`arn:aws:scheduler:ap-south-1:111111111111:schedule/${scheduleGroup}/wiki-review-reminders`}));
      } catch (error) {
        console.error("Scheduler protocol fixture rejected a request",error.message);
        response.writeHead(400).end();
      }
    });
    await new Promise((resolve,reject)=>{scheduler.once("error",reject);scheduler.listen(0,"127.0.0.1",resolve);});
    identity=await startIdentityFixture();
    if (process.env.WIKI_VERIFY_WITHOUT_MANAGED_EMAIL !== "1") mail=await startManagedEmailFixture();
    const runtimeDatabase=new URL(database);runtimeDatabase.hostname=containerHost;
    const bundle=join(directory,"environment");
    await writeFile(bundle,[
      `DATABASE_URL=${runtimeDatabase.href}`,`APP_URL=${origin}`,`BETTER_AUTH_SECRET=${secret}`,`DEMO_PASSWORD=${password}`,
      "AWS_REGION=ap-south-1",`AWS_SCHEDULER_GROUP=${scheduleGroup}`,`AWS_SCHEDULER_EXECUTION_ROLE_ARN=${invokeRole}`,
      `WIKI_REVIEW_FUNCTION_ARN=${functionArn}`,...identity.env,
      ...(mail ? [`NEANDER_EMAIL_API_URL=http://${containerHost}:${mail.server.address().port}`] : []),"",
    ].join("\n"),{mode:0o644});
    const networking=process.platform==="linux" ? ["--network","host","--env",`PORT=${Number(configured.port || 8080)}`] : ["--publish","127.0.0.1::8080"];
    // The SDK signs real Scheduler API requests. This isolated endpoint and
    // credentials exist only in the verification container's environment.
    const fixture=[
      "--env",`AWS_ENDPOINT_URL_SCHEDULER=http://${containerHost}:${scheduler.address().port}`,
      "--env","AWS_ACCESS_KEY_ID=wiki-test-scheduler-key","--env","AWS_SECRET_ACCESS_KEY=wiki-test-scheduler-secret",
      "--mount",`type=bind,src=${resolve("scripts/verification/fixture-identity-fetch.mjs")},dst=/run/wiki-identity-fixture.mjs,readonly`,
      "--env",`FIREBASE_AUTH_EMULATOR_HOST=${containerHost}:${identity.server.address().port}`,
      "--env",`WIKI_FIXTURE_IDENTITY_ENDPOINT=http://${containerHost}:${identity.server.address().port}`,
      "--env","NODE_OPTIONS=--import=/run/wiki-identity-fixture.mjs",
    ];
    await exec("docker",["run","--detach","--name",name,"--mount",`type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`,...networking,...fixture,image],{timeout:60000});started=true;
    upstreamPort=process.platform==="linux" ? Number(configured.port || 8080) : Number((await exec("docker",["port",name,"8080/tcp"])).stdout.trim().split(":").at(-1));
    await ready();
    if (startupOnly) {
      assert.equal(configuredSchedule?.Target.Arn,functionArn);
      console.info("PASS: migrated Gather image starts with the identity and scheduler fixtures.");
      return;
    }
    async function client() {
      const context=await request.newContext({baseURL:origin,ignoreHTTPSErrors:true,extraHTTPHeaders:{origin}});contexts.push(context);return context;
    }
    const hashes=(await db.query("SELECT id,user_id,password FROM auth_accounts WHERE user_id=ANY($1::text[]) ORDER BY id",[demo.users.map(person=>person.id)])).rows;
    assert.equal((await db.query("SELECT count(*)::int AS count FROM pages")).rows[0].count,9);
    await seed();assert.deepEqual((await db.query("SELECT id,user_id,password FROM auth_accounts WHERE user_id=ANY($1::text[]) ORDER BY id",[demo.users.map(person=>person.id)])).rows,hashes);
    const roles=new Map();
    for(const person of demo.users) {
      const context=await client();await json(await context.post("/api/auth/sign-in/email",{data:{email:person.email,password}}));
      const identity=await json(await context.get("/api/me"));assert.equal(identity.user.id,person.id);assert.equal(identity.companies[0].companyId,demo.companyId);assert.equal(identity.companies[0].role,person.role);roles.set(person.role,context);
    }
    const admin=roles.get("admin"),viewer=roles.get("viewer"),editor=roles.get("editor"),anonymous=await client();
    identity.rejectNextWrongTenant(demo.users[0].email);
    await json(await anonymous.post("/api/auth/sign-in/email",{data:{email:demo.users[0].email,password}}),503);
    await json(await anonymous.get("/api/me"),401);
    const base=`/api/companies/${demo.companyId}/pages`,welcome=fixturePages[0],restricted=fixturePages.find(page=>page.restricted);
    assert.equal((await json(await admin.get(base))).pages.length,9);
    assert.equal((await json(await viewer.get(base))).pages.length,8);
    await json(await viewer.get(`${base}/${restricted.id}`),404);
    await json(await editor.get(`${base}/${restricted.id}`));
    // A viewer can read this page but not add to it. Of a page they cannot open, they learn nothing.
    await json(await viewer.post(base,{data:{title:"Viewer must not create",parentId:fixturePages.at(-1).id}}),403);
    await json(await viewer.post(base,{data:{title:"Viewer must not create",parentId:restricted.id}}),404);
    await json(await admin.post(base,{headers:{origin:"https://other.apps.neander.ai"},data:{title:"Cross-origin must not create",parentId:fixturePages.at(-1).id}}),403);
    await json(await anonymous.post("/api/auth/request-password-reset",{data:{email:"admin@pages.test"}}),mail ? 200 : 503);
    if (mail) {
      const reset=[...mail.jobs.values()].find(job=>job.message.subject==="Reset your Neander Team Wiki password");
      assert.match(reset?.message.html ?? "",/Reset password/);
      assert.equal(reset.message.to,"admin@pages.test");
      await json(await admin.post(`${base}/${restricted.id}/comments`,{data:{body:"Please check this @editor."}}));
    }
    const outsider=await client();
    await json(await outsider.post("/api/register",{data:{name:"Independent test user",companyName:"Independent test workspace",email:`independent-${randomUUID()}@pages.test`,password}}));
    assert.notEqual((await json(await outsider.get("/api/me"))).companies[0].companyId,demo.companyId);
    await json(await outsider.get(base),404);
    const markdown=await admin.get(`${base}/${welcome.id}/export-markdown`);assert.equal(markdown.status(),200);assert.match(await markdown.text(),/pages:page-title/);
    const snapshot=await json(await admin.post(`${base}/${welcome.id}/public-snapshot`,{data:{}}));assert.equal(new URL(snapshot.url).origin,origin);
    const publicView=await anonymous.get(snapshot.url);assert.equal(publicView.status(),200);assert.match(await publicView.text(),/Welcome to Neander Team Wiki/);
    await json(await admin.delete(`${base}/${welcome.id}/public-snapshot`,{data:{}}));assert.equal((await anonymous.get(snapshot.url)).status(),404);
    browser=await chromium.launch();
    await verifyInvitation(browser,origin,db,demo.users.find(person=>person.role==="admin").id,admin,mail);
    const context=await browser.newContext({viewport:{width:1500,height:1000},ignoreHTTPSErrors:true,storageState:await admin.storageState()});
    const page=await context.newPage();page.setDefaultTimeout(20000);
    await page.goto(origin);assert.match(await page.title(),/Team Wiki/);
    await page.getByRole("heading",{name:"Home",exact:true}).waitFor();await page.getByRole("button",{name:`Switch workspace, now ${demo.companyName}`,exact:true}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('[aria-label="Loading pages"]'));
    await page.getByRole("button",{name:"New page",exact:true}).last().waitFor();
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox",{name:"Search pages",exact:true}).fill("handbook");
    await page.getByRole("option",{name:/^Team handbook/}).first().waitFor();
    await page.keyboard.press("Escape");await page.getByRole("dialog").waitFor({state:"hidden"});
    const capture=process.env.PAGES_CAPTURE_DIRECTORY;
    if(capture){await mkdir(join(capture,"screenshots"),{recursive:true});await page.screenshot({animations:"disabled",path:join(capture,"thumbnail.png")});}
    for(const [record,file] of [[welcome,"document"],[fixturePages[6],"project-tracker"]]) {
      await page.goto(`${origin}/p/${record.id}?company=${demo.companyId}`);
      await page.getByRole("textbox",{name:"Page title",exact:true}).waitFor();
      await page.waitForFunction(()=>document.querySelector('[aria-label="Page content"] .tiptap')?.getAttribute("contenteditable")==="true");
      assert.equal(await page.getByRole("textbox",{name:"Page title",exact:true}).inputValue(),record.title);
      if(file==="project-tracker")await page.locator('[aria-label="Page content"] .tableWrapper table').waitFor();
      if(capture)await page.screenshot({animations:"disabled",path:join(capture,"screenshots",file+".png")});
    }
    await page.setViewportSize({width:390,height:844});
    await page.waitForFunction(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),"Built mobile app must have no page overflow");
    await page.setViewportSize({width:1500,height:1000});await page.goto(`${origin}/settings/members?company=${demo.companyId}`);
    await page.getByRole("heading",{name:"Members",exact:true}).waitFor();await page.getByText("viewer@pages.test",{exact:true}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('[aria-label="Loading pages"]'));
    if(capture)await page.screenshot({animations:"disabled",path:join(capture,"screenshots","members.png")});
    await page.setViewportSize({width:375,height:812});
    const settingsNav=page.getByRole("navigation",{name:"Settings",exact:true});
    const audit=settingsNav.getByRole("link",{name:"Audit log",exact:true});
    await audit.scrollIntoViewIfNeeded();
    assert.ok(await audit.evaluate(button=>{
      const range=document.createRange();
      range.selectNodeContents(button);
      const bounds=range.getBoundingClientRect();
      return bounds.left>=0 && bounds.right<=window.innerWidth;
    }),"Every mobile settings label can be brought into view at 375px.");
    const invite=page.getByRole("button",{name:"Invite people",exact:true});
    await invite.focus();await page.keyboard.press("Enter");
    const inviteDialog=page.getByRole("dialog",{name:"Invite people"});
    await inviteDialog.getByLabel("Work email").waitFor();
    assert.ok(await inviteDialog.evaluate(element=>element.contains(document.activeElement)));
    await page.keyboard.press("Escape");
    await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==="Invite people");
    const loginContext=await browser.newContext({viewport:{width:375,height:812},ignoreHTTPSErrors:true});
    const login=await loginContext.newPage();
    await login.goto(origin);
    await login.getByLabel("Email address",{exact:true}).fill("admin@pages.test");
    await login.getByLabel("Password",{exact:true}).fill("known-invalid-fixture-password");
    await login.getByRole("button",{name:"Sign in",exact:true}).click();
    await login.getByRole("alert").waitFor();
    await login.waitForFunction(()=>document.activeElement?.getAttribute("role")==="alert");
    await loginContext.close();
    await context.close();await browser.close();browser=undefined;
    const stored=(await json(await admin.get(`${base}/${welcome.id}`))).page;
    const changed=[...stored.content,{id:randomUUID(),type:"paragraph",props:{},children:[],content:[{type:"text",text:"Verified persistent template edit",styles:{}}]}];
    await json(await admin.put(`${base}/${welcome.id}/content`,{data:{baseRevision:stored.revision,content:changed}}));
    await seed();await exec("docker",["restart",name],{timeout:60000});await ready();
    assert.match(JSON.stringify((await json(await admin.get(`${base}/${welcome.id}`))).page.content),/Verified persistent template edit/);
    const linked=(await db.query("SELECT id,user_id,password,provider_id FROM auth_accounts WHERE user_id=ANY($1::text[]) ORDER BY id",[demo.users.map(person=>person.id)])).rows;
    assert.deepEqual(linked,hashes.map(row=>({id:row.id,user_id:row.user_id,password:null,provider_id:"identity-platform"})));
    assert.ok(hashes.every(row=>identity.matchesImported(row.user_id,row.password)),
      "Repeat seeding and restarting preserve exact original credentials under the same native UID.");
    assert.ok(registrations.includes("POST") && registrations.includes("PUT"),"Scheduler was registered and reconciled after restarting.");
    const callback=origin+"/api/internal/review-reminders";
    assert.equal((await anonymous.post(callback)).status(),401);
    assert.equal((await anonymous.post(callback,{headers:{authorization:"Bearer "+"a".repeat(64)}})).status(),401);
    const scheduledToken=JSON.parse(configuredSchedule.Target.Input).token;
    assert.equal((await anonymous.get(callback,{headers:{authorization:`Bearer ${scheduledToken}`}})).status(),405);
    const reviewFixturePages=[];
    const editorId=demo.users.find(person=>person.role==="editor").id;
    for (let i=0;i<19;i++) {
      const pageId=randomUUID();
      await db.query("INSERT INTO pages (id,company_id,owner_id,title,slug,created_at,review_interval_days) VALUES ($1,$2,$3,$4,$5,now()-interval '3 days',1)",
        [pageId,demo.companyId,editorId,"Scheduled review "+i,"scheduled-review-"+i]);
      reviewFixturePages.push(pageId);
    }
    const deniedId=randomUUID();
    await db.query("INSERT INTO pages (id,company_id,owner_id,title,slug,created_at,review_interval_days,inherits) VALUES ($1,$2,$3,$4,$5,now()-interval '3 days',1,false)",
      [deniedId,demo.companyId,editorId,"Private unavailable review","private-unavailable-review"]);
    const rows=()=>db.query("SELECT page_id,recipient_id,dedupe_key,email_status FROM notifications WHERE kind='review_due' AND page_id=ANY($1::uuid[]) ORDER BY page_id",
      [[...reviewFixturePages,deniedId]]).then(result=>result.rows);
    async function invokeScheduledHandler(firstBatchOnly) {
      const source=`
        import { handler } from "./functions/review-reminders/index.mjs";
        let calls=0;
        const deadline=Date.now()+29_000;
        const result=await handler({token:process.env.WIKI_FIXTURE_CALLBACK_TOKEN},{
          getRemainingTimeInMillis:()=>process.env.WIKI_FIXTURE_ONE_BATCH==="1" && calls++>0 ? 11_000 : deadline-Date.now()
        });
        console.log(JSON.stringify(result));
      `;
      const result=await exec(process.execPath,["--input-type=module","--eval",source],{
        timeout:32000,env:{...process.env,NODE_EXTRA_CA_CERTS:cert,REVIEW_APP_ORIGIN:origin,
          WIKI_FIXTURE_CALLBACK_TOKEN:scheduledToken,WIKI_FIXTURE_ONE_BATCH:firstBatchOnly?"1":"0"},
      });
      return JSON.parse(result.stdout);
    }
    assert.equal((await invokeScheduledHandler(true)).more,true);
    const initial=await rows();assert.ok(initial.length>0 && initial.length<reviewFixturePages.length);
    const cursor=await db.query("SELECT last_page_id FROM review_sweep_cursor WHERE id=1");
    assert.ok(cursor.rows[0].last_page_id);
    await exec("docker",["restart",name],{timeout:60000});await ready();
    assert.equal((await invokeScheduledHandler(false)).more,false);
    const finished=await rows();
    assert.equal(finished.length,reviewFixturePages.length);
    assert.ok(finished.every(row=>row.recipient_id===editorId && row.email_status===(mail ? "sending" : "unavailable")));
    if (mail) {
      // Advance only the fixture poll time. The exact committed scheduler callback then fetches provider receipts.
      await db.query("UPDATE managed_email_jobs SET next_at=now() WHERE status='queued'");
      assert.equal((await invokeScheduledHandler(false)).more,false);
      const reviewJobs=(await db.query("SELECT status,provider_message_id FROM managed_email_jobs WHERE kind='review-reminder'")).rows;
      assert.equal(reviewJobs.length,reviewFixturePages.length);
      assert.ok(reviewJobs.every(row=>row.status==="accepted" && row.provider_message_id));
      const reviewSends=[...mail.jobs.values()].filter(job=>job.message.subject.startsWith("A page is due"));
      assert.equal(reviewSends.length,reviewFixturePages.length);
      assert.ok(reviewSends.every(job=>job.message.to==="editor@pages.test" && !job.message.text.includes("Private unavailable review")));
      assert.ok([...mail.jobs.values()].some(job=>job.message.subject.startsWith("You were mentioned on") && job.message.to==="editor@pages.test"));
      assert.equal(new Set(mail.calls.filter(call=>call.method==="POST").map(call=>call.key)).size,mail.calls.filter(call=>call.method==="POST").length);
      console.info("PASS: managed mail SigV4 fixture, invitation/reset/mention and 19 authorized scheduled review receipts.");
    }
    assert.equal(new Set(finished.map(row=>row.dedupe_key)).size,reviewFixturePages.length);
    assert.ok(finished.every(row=>row.page_id!==deniedId));
    assert.equal((await invokeScheduledHandler(false)).more,false);
    assert.deepEqual(await rows(),finished);
    const editorEmail=demo.users.find(person=>person.role==="editor").email;
    const token=randomUUID();
    await db.query("INSERT INTO auth_verifications (id,identifier,value,expires_at) VALUES ($1,$2,$3,now()+interval '30 minutes')",
      [randomUUID(),"reset-password:"+token,editorId]);
    const originalEpoch=(await db.query("SELECT credential_epoch FROM managed_identities WHERE user_id=$1",[editorId])).rows[0].credential_epoch;
    await db.query(`ALTER TABLE managed_identities ADD CONSTRAINT verification_hold_identity_commit
      CHECK (email <> 'editor@pages.test' OR credential_epoch = ${db.escapeLiteral(originalEpoch)}) NOT VALID`);
    const newPassword="local fixture reset credential "+randomUUID();
    const resetPayload={data:{token,newPassword}};
    await json(await anonymous.post("/api/auth/reset-password",resetPayload),500);
    assert.equal(identity.count(editorId),1);
    await json(await editor.get("/api/me"),401);
    await db.query("ALTER TABLE managed_identities DROP CONSTRAINT verification_hold_identity_commit");
    await exec("docker",["restart",name],{timeout:60000});await ready();
    await json(await anonymous.post("/api/auth/reset-password",resetPayload));
    await json(await anonymous.post("/api/auth/reset-password",resetPayload),400);
    assert.equal(identity.count(editorId),1);
    await json(await editor.get("/api/me"),401);
    await json(await editor.post("/api/auth/sign-in/email",{data:{email:editorEmail,password}}),401);
    await json(await editor.post("/api/auth/sign-in/email",{data:{email:editorEmail,password:newPassword}}));
    assert.equal((await json(await editor.get("/api/me"))).user.id,editorId);
    console.info("PASS: production image with native Identity Platform and Scheduler protocol fixtures, scoped roles and work continued across restart.");
  } finally {
    await browser?.close();for(const context of contexts)await context.dispose();
    if(started)await exec("docker",["rm","--force",name],{timeout:30000}).catch(()=>{});
    if(proxy)await new Promise(resolve=>proxy.close(resolve));if(scheduler)await new Promise(resolve=>scheduler.close(resolve));if(identity)await new Promise(resolve=>identity.server.close(resolve));if(mail)await new Promise(resolve=>mail.server.close(resolve));await db.end();await rm(directory,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
