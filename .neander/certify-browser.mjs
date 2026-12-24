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

export async function preparePastePage(write, base) {
  const { id: pageId } = await write(base, "POST", { title: "Clipboard examples" });
  const endpoint = `${base}/${pageId}/content`;
  const initialGrid = Array.from({ length: 3 }, () => Array(5).fill(""));
  initialGrid[2][4] = "Keep this cell";
  const tables = ["tsv", "html", "prose", "sparse"].map(id => ({
    id, type: "table", props: {}, content: {
      type: "tableContent",
      ...(id === "tsv" ? { headerRows: 1, columnWidths: [154, null, null, null, null] } : {}),
      rows: initialGrid.map(row => ({
        cells: row.map(text => ({ type: "tableCell", props: {}, content: text ? [{ type: "text", text, styles: {} }] : [] })),
      })),
    },
  }));
  await write(endpoint, "PUT", { baseRevision: 1, content: tables });
  return { pageId, endpoint, initialGrid };
}

export async function verifyTablePaste(page, { origin, pageId, endpoint, initialGrid }, check) {
  await page.goto(`${origin}/p/${pageId}`);
  const editor = page.locator('.bn-editor[contenteditable="true"]').first();
  const table = (index) => editor.locator(".tableWrapper table").nth(index);
  const grid = (index) => table(index).locator("tr").evaluateAll(rows =>
    rows.map(row => Array.from(row.querySelectorAll("td, th"), cell => cell.innerText.trim())));
  const waitForSave = () => page.waitForResponse(response =>
    response.request().method() === "PUT" && new URL(response.url()).pathname === endpoint && response.ok());
  const withSave = async (edit) => {
    const saved = waitForSave();
    await edit();
    await saved;
    await page.locator(".pw-save-saved").waitFor();
  };
  const paste = async (index, plain, formatted, row = 0, column = 0) => {
    await table(index).locator("tr").nth(row).locator("td, th").nth(column).locator("p").click();
    await editor.evaluate((element, data) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", data.plain);
      if (data.formatted) clipboardData.setData("text/html", data.formatted);
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, { plain, formatted });
  };
  const matrix = [
    ["Name", "Role", "Team", "Shift"],
    ...Array.from({ length: 6 }, (_, row) => [`Person ${row + 1}`, "Reviewer", "Docs", "Late"]),
  ];
  matrix[1][2] = "";
  const tsvMatrix = matrix.map(row => [...row]);
  tsvMatrix[0][0] = '<Name & "role">';
  tsvMatrix[1][0] = "Person 1\nSecond line";
  tsvMatrix[2][0] = "Person 2\tWeekend";
  const tsv = tsvMatrix.map(row => row.map(cell => /["\n\t]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell).join("\t")).join("\r\n") + "\r\n";
  const html = '<table><tbody>' + matrix.map((row, rowIndex) => '<tr>' +
    row.map((cell, column) => '<td>' + (rowIndex === 0 && column === 0 ? `<strong>${cell}</strong>` : cell) + '</td>').join('') +
    '</tr>').join('') + '</tbody></table>';
  const expectedGrid = (values) => values.map((row, index) => [...row, initialGrid[index]?.[4] ?? ""]);

  await withSave(() => paste(0, tsv));
  assert.deepEqual(await grid(0), expectedGrid(tsvMatrix), "TSV creates cells and preserves the existing fifth column");
  assert.equal(await table(0).locator("tr").first().locator("th").count(), 5, "TSV preserves the header row");
  assert.match(await table(0).locator("col").first().getAttribute("style") ?? "", /154px/, "TSV preserves the column width");
  check("tsv-fills-grid-and-preserves-table", true);
  await withSave(() => page.keyboard.press("Control+z"));
  assert.deepEqual(await grid(0), initialGrid, "one undo restores the original table");
  await withSave(() => page.keyboard.press("Control+Shift+z"));
  assert.deepEqual(await grid(0), expectedGrid(tsvMatrix));

  check("tsv-undo-and-redo", true);
  await paste(0, "Other\tValues\nMore\tData\nNext\tRow", undefined, 0, 4);
  await page.getByRole("status").filter({ hasText: "Choose an empty range" }).waitFor();
  assert.deepEqual(await grid(0), expectedGrid(tsvMatrix), "a paste that overlaps existing cells leaves the grid intact");

  check("tsv-preserves-occupied-range", true);
  await withSave(() => paste(1, "Plain fallback", html));
  assert.deepEqual(await grid(1), expectedGrid(matrix), "formatted HTML still uses native table paste");
  assert.equal(await table(1).locator("strong").innerText(), "Name");

  check("formatted-html-fills-grid-and-keeps-formatting", true);

  const prose = "An ordinary *first* line\n\nAn ordinary second line";
  await withSave(() => paste(2, prose));
  await page.getByRole("status").filter({ hasText: "copy a formatted table" }).waitFor();
  const proseGrid = initialGrid.map(row => [...row]);
  proseGrid[0][0] = prose;
  assert.deepEqual(await grid(2), proseGrid, "ordinary multiline text stays in one cell");

  check("multiline-prose-stays-in-one-cell-with-hint", true);

  const sparseGrid = initialGrid.map(row => [...row]);
  sparseGrid[1][2] = "First";
  sparseGrid[2][3] = "Second";
  await withSave(() => paste(3, "First\t\r\n\tSecond", undefined, 1, 2));
  assert.deepEqual(await grid(3), sparseGrid, "sparse TSV preserves the diagonal, blank cells, and adjacent content");
  assert.equal(await page.getByRole("status").filter({ hasText: "copy a formatted table" }).count(), 0);

  check("sparse-tsv-preserves-blanks-and-adjacent-content", true);

  await page.reload();
  await editor.waitFor();
  assert.deepEqual(await grid(0), expectedGrid(tsvMatrix));
  assert.equal(await table(0).locator("tr").first().locator("th").count(), 5);
  assert.match(await table(0).locator("col").first().getAttribute("style") ?? "", /154px/);
  assert.deepEqual(await grid(1), expectedGrid(matrix));
  assert.equal(await table(1).locator("strong").innerText(), "Name");
  assert.deepEqual(await grid(2), proseGrid);
  assert.deepEqual(await grid(3), sparseGrid);
  check("pasted-content-persists-after-reload", true);
}
