import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readNotionClipboard } from "../src/neander-design-pack/notion/0.1.0/NotionClipboard.ts";
import { NotionEmbedFrame } from "../src/neander-design-pack/notion/0.1.0/NotionEmbedFrame.ts";

test("pasted embeds require approval and render with the fixed frame policy", () => {
  const url = "https://example.test/video";
  const clipboardFrame = { src: url, title: "Video", sandbox: "", allow: "fullscreen" };
  const contents = (embed: unknown) => JSON.stringify([{
    id: "group", type: "group", text: "", children: [{
      id: "columns", type: "columns", text: "", columnBlocks: [[{
        id: "video", type: "embed", text: "", url, embed,
      }]],
    }],
  }]);
  assert.throws(() => readNotionClipboard(contents({ src: 42 })), /Invalid embed payload/);

  const [group] = readNotionClipboard(contents(clipboardFrame));
  const [block] = group.children![0].columnBlocks![0];
  assert.equal(block.url, url);
  assert.equal(renderToStaticMarkup(createElement(NotionEmbedFrame, { embed: block.embed })), "");

  const approvedFrame = { ...clipboardFrame, src: `${block.url}/player` };
  const html = renderToStaticMarkup(createElement(NotionEmbedFrame, { embed: approvedFrame }));
  assert.match(html, /<iframe\b/);
  assert.ok(html.includes(`src="${approvedFrame.src}"`));
  assert.ok(html.includes('sandbox=""'));
  const restricted = renderToStaticMarkup(createElement(NotionEmbedFrame, { embed: {
    ...approvedFrame, sandbox: 'allow-scripts allow-same-origin',
  } }));
  assert.ok(restricted.includes('sandbox="allow-scripts"'));
  assert.ok(!restricted.includes('allow-same-origin'));
  assert.ok(html.includes('allow="camera &#x27;none&#x27;; microphone &#x27;none&#x27;; geolocation &#x27;none&#x27;"'));
});
