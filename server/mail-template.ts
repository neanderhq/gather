const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);

export function renderGatherEmail(copy: { subject: string; context: string; action: string }, url: string, company?: { name: string; logo: string }) {
  const { protocol } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") throw new TypeError("Email action must use HTTP or HTTPS.");
  const subject = escapeHtml(copy.subject);
  const context = escapeHtml(copy.context);
  const action = escapeHtml(copy.action);
  const href = escapeHtml(url);

  // White behind the logo, so a dark one can be seen in every mail program.
  const sender = company ? `          <p style="margin:0 0 18px;font-size:16px;line-height:32px;font-weight:bold;word-break:break-word"><img src="${escapeHtml(company.logo)}" alt="" height="32" style="height:32px;max-width:140px;vertical-align:middle;background:#ffffff;margin-right:10px">${escapeHtml(company.name)}</p>\n` : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>${subject}</title>
</head>
<body style="margin:0;background:#f4f4ef;color:#202124;font-family:Arial,Helvetica,sans-serif">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${context}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4ef">
    <tr><td align="center" style="padding:24px 16px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;table-layout:fixed;background:#ffffff;border:1px solid #d8d9d1;border-radius:12px;text-align:left">
        <tr><td style="padding:22px 24px;background:#f9faf5;border-bottom:1px solid #d8d9d1;border-radius:12px 12px 0 0;font-size:18px;line-height:24px;font-weight:bold">Neander Team Wiki</td></tr>
        <tr><td style="padding:24px">
${sender}          <h1 style="margin:0 0 14px;font-size:24px;line-height:1.28;word-break:break-word;overflow-wrap:anywhere">${subject}</h1>
          <p style="margin:0 0 24px;color:#373a3c;font-size:16px;line-height:1.55;word-break:break-word;overflow-wrap:anywhere">${context}</p>
          <a href="${href}" style="display:inline-block;background:#1d4ed8;color:#ffffff;border-radius:6px;padding:12px 18px;font-size:16px;font-weight:bold;line-height:20px;text-decoration:underline">${action}</a>
          <p style="margin:24px 0 4px;color:#4b5563;font-size:14px;line-height:21px">If the button doesn’t work, copy this link into your browser.</p>
          <p style="margin:0;color:#1e40af;font-size:14px;line-height:21px;word-break:break-all;overflow-wrap:anywhere">${href}</p>
        </td></tr>
        <tr><td style="padding:18px 24px;border-top:1px solid #d8d9d1;color:#4b5563;font-size:14px;line-height:21px">Sent by Neander Team Wiki, your team wiki.</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}
