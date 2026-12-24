import assert from 'node:assert/strict';

const paragraphLabel = 'Read the handbook';
const cellLabel = 'Open team handbook';
const intranetLabel = 'Open team intranet';
const destinationTitle = 'Fictional handbook';

export async function prepareLinkPages(write, base) {
  const { id: sourceId } = await write(base, 'POST', { title: 'Fictional directory' });
  const { id: destinationId } = await write(base, 'POST', { title: destinationTitle });
  const sourceApiPath = `${base}/${sourceId}`;
  const inline = text => [{ type: 'text', text, styles: {} }];
  await write(`${sourceApiPath}/content`, 'PUT', { baseRevision: 1, content: [
    { id: 'directory', type: 'paragraph', content: inline(`${paragraphLabel} before Friday.`) },
    { id: 'resources', type: 'table', content: { type: 'tableContent', rows: [
      { cells: [cellLabel, intranetLabel].map(text => ({ type: 'tableCell', props: {}, content: inline(text) })) },
    ] } },
  ] });
  return { sourceId, destinationId, sourceApiPath };
}

export async function verifyPageLinks(page, { origin, sourceId, destinationId, sourceApiPath }, check) {
  const destinationPath = `/p/${destinationId}`;
  const destinationUrl = origin + destinationPath;
  await page.goto(`${origin}/p/${sourceId}`);
  const editor = page.locator('.bn-editor[contenteditable="true"]');
  const dialog = page.getByRole('dialog');
  const field = dialog.getByRole('textbox', { name: 'Link URL' });
  const apply = dialog.getByRole('button', { name: 'Apply link' });
  const paragraph = editor.locator('p').getByRole('link', { name: paragraphLabel, exact: true });
  const tableLink = editor.locator('td').getByRole('link', { name: cellLabel, exact: true });
  const saved = page.getByRole('status').filter({ hasText: /^Saved$/ });

  async function select(label) {
    await editor.evaluate((element, text) => {
      element.focus();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = node.textContent.indexOf(text);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + text.length);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        return;
      }
      throw new Error('The fictional link label is missing');
    }, label);
    await page.getByRole('button', { name: 'Create link', exact: true }).waitFor();
  }

  function verify(name, passed) {
    check(name, passed);
    assert.ok(passed, name);
  }

  await select(paragraphLabel);
  await page.getByRole('button', { name: 'Create link', exact: true }).click();
  await field.fill('https://');
  await apply.click();
  await dialog.getByRole('alert').waitFor();
  const afterValidation = await page.request.get(origin + sourceApiPath);
  verify('invalid-url-keeps-draft', await editor.locator('p a').count() === 0 &&
    afterValidation.ok() && (await afterValidation.json()).page.revision === 2);

  // Inject one failed autosave in this browser session. Retry reaches the real app.
  await page.route(`**${sourceApiPath}/content`, route =>
    route.fulfill({ status: 503, json: { message: 'Fictional save interruption.' } }), { times: 1 });
  await field.fill(`  ${destinationUrl}  `);
  await field.press('Enter');
  await page.getByRole('alert').filter({ hasText: 'Fictional save interruption.' }).waitFor();
  verify('failed-save-keeps-selection-and-link',
    await page.evaluate(() => window.getSelection()?.toString()) === paragraphLabel &&
    await paragraph.getAttribute('href') === destinationUrl);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await saved.waitFor();
  await page.reload();
  verify('retry-persists-paragraph-link', await paragraph.getAttribute('href') === destinationUrl);

  await select(cellLabel);
  await page.keyboard.press('Control+k');
  await field.fill(destinationPath);
  await apply.click();
  await tableLink.waitFor();
  await saved.waitFor();
  await page.reload();
  verify('absolute-and-relative-links-persist', await paragraph.getAttribute('href') === destinationUrl &&
    await tableLink.getAttribute('href') === destinationPath);
  for (const [link, name] of [[paragraph, 'paragraph-link-opens-page'], [tableLink, 'table-link-opens-page']]) {
    const opening = page.waitForEvent('popup');
    await link.click({ modifiers: ['Control'] });
    const destination = await opening;
    await destination.waitForURL(destinationUrl);
    const title = destination.getByRole('textbox', { name: 'Page title', exact: true });
    verify(name, await title.inputValue() === destinationTitle);
    await destination.close();
  }

  async function placeCursorIn(label) {
    await select(label);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowRight');
  }
  await placeCursorIn(paragraphLabel);
  await page.getByRole('button', { name: 'Edit link', exact: true }).click();
  verify('edit-targets-existing-link', await field.inputValue() === destinationUrl);
  await field.fill(destinationPath);
  await apply.click();
  const waitForParagraphHref = href => page.waitForFunction(value =>
    Array.from(document.querySelectorAll('.bn-editor p a')).some(link => link.getAttribute('href') === value), href);
  await waitForParagraphHref(destinationPath);
  await page.keyboard.press('Control+z');
  await waitForParagraphHref(destinationUrl);
  check('undo-restores-link-destination', true);
  await placeCursorIn(cellLabel);
  await page.getByRole('button', { name: 'Remove link', exact: true }).click();
  await tableLink.waitFor({ state: 'detached' });
  await saved.waitFor();
  await page.reload();
  verify('removal-keeps-table-label-after-reload', await paragraph.getAttribute('href') === destinationUrl &&
    await tableLink.count() === 0 && await editor.locator('td').getByText(cellLabel, { exact: true }).textContent() === cellLabel);

  await select(intranetLabel);
  await page.getByRole('button', { name: 'Create link', exact: true }).click();
  await field.fill('intranet');
  await apply.click();
  const intranetLink = editor.locator('td').getByRole('link', { name: intranetLabel, exact: true });
  await intranetLink.waitFor();
  await saved.waitFor();
  await page.reload();
  verify('single-label-hostname-persists', await intranetLink.getAttribute('href') === 'https://intranet');
}
