'use strict';

// Run against an already started SYNTHETIC demo. Never start jobs against live SF.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const path = require('node:path');
const base = process.env.UI_BASE_URL || 'http://localhost:4004/variablepay.eligibility/index.html';
const api = path => new URL(`/eligibility${path}`, base);

async function main() {
  const settings = await (await fetch(api('/Settings(1)'), { signal: AbortSignal.timeout(10000) })).json();
  assert.equal(settings.sourceMode, 'demo', 'UI smoke tests require the synthetic demo profile, not a live server.');
  const originalRules = (await (await fetch(api('/TimeTypes'))).json()).value;
  const browser = await puppeteer.launch({ headless: true, args: ['--disable-features=DeprecateUnload'] });
  let page;
  const errors = [];
  try {
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const body = () => page.$eval('body', element => element.innerText);
    const button = async text => {
      await page.waitForFunction(label => [...document.querySelectorAll('button')]
        .some(element => {
          const rect = element.getBoundingClientRect();
          return element.textContent.trim() === label && rect.height > 0
            && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }), {}, text);
      await page.waitForNetworkIdle({ idleTime: 200 });
      const id = await page.evaluate(label => [...document.querySelectorAll('button')]
        .find(element => {
          const rect = element.getBoundingClientRect();
          return element.textContent.trim() === label && rect.height > 0
            && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        })?.id, text);
      assert.ok(id, `Missing visible button: ${text}`);
      await page.locator(`#${id}`).click();
    };
    const tab = async text => {
      const id = await page.evaluate(label => [...document.querySelectorAll('[role="tab"]')]
        .find(element => element.textContent.trim().replace(/\s*\(\d+\)$/, '') === label && element.getBoundingClientRect().height > 0)?.id, text);
      assert.ok(id, `Missing visible tab: ${text}`);
      await page.click(`#${id}`);
    };
    const navigate = async section => {
      const selector = `[id$="--nav${section}"]`;
      await page.waitForFunction(selector => {
        const element = document.querySelector(selector);
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        return rect.height > 0 && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }, {}, selector);
      await page.locator(selector).click();
    };
    const fill = async (selector, value) => {
      await page.click(selector);
      if (await page.$eval(selector, element => element.type === 'number')) {
        await page.keyboard.press('End');
        for (let i = 0; i < 12; i++) await page.keyboard.press('Backspace');
      } else {
        const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
        await page.keyboard.down(modifier);
        await page.keyboard.press('a');
        await page.keyboard.up(modifier);
        await page.keyboard.press('Backspace');
      }
      await page.type(selector, value);
      await page.keyboard.press('Tab');
    };

    await page.goto(base, { waitUntil: 'networkidle0' });
    assert.ok((await body()).includes('New execution'));
    assert.ok(!(await body()).includes('Eligibility periods'));
    await button('New execution');
    await page.waitForSelector('[role="dialog"]', { visible: true });
    await button('Start batch job');
    await page.waitForSelector('[role="dialog"]', { hidden: true });
    await page.waitForFunction(() => document.body.innerText.includes('Processed 5 employees: 5 successful, 0 failed.'), { timeout: 15000 });
    const jobId = new URL(page.url()).hash.split('/').at(-1);
    assert.ok(!(await body()).includes('Eligible share'));
    assert.ok(!(await body()).includes('Eligibility periods'));
    console.log('PASS execution trigger and isolated monitoring page');

    assert.ok((await body()).includes('Not sent'));
    await button('Send results to SuccessFactors');
    await button('Send');
    await page.waitForFunction(() => document.body.innerText.includes('Results sent'), { timeout: 10000 });
    await button('OK');
    await page.waitForFunction(() => !document.body.innerText.includes('Not sent') && document.body.innerText.includes('Simulated in this PoC'));
    const sent = await (await fetch(api(`/CalculationJobs(${jobId})`))).json();
    assert.ok(sent.sentAt); assert.equal(sent.sentEmployees, 5);
    console.log('PASS send results to SuccessFactors (simulated MDF upsert)');

    await button('View calculations');
    await page.waitForFunction(() => location.hash.startsWith('#/calculations?'));
    await page.waitForFunction(() => document.querySelectorAll('[id$="--resultsTable"] tbody tr.sapMLIB').length === 5);
    assert.ok(page.url().includes(`execution=${jobId}`));
    assert.ok(!(await body()).includes('New execution'));
    await fill('[id$="--employeeFilter-inner"]', '12345678');
    await fill('[id$="--countryFilter-inner"]', 'SWE');
    await button('Go');
    await page.waitForFunction(() => document.querySelectorAll('[id$="--resultsTable"] tbody tr.sapMLIB').length === 1);
    assert.ok(page.url().includes('employee=12345678'));
    console.log('PASS result list, execution scope, employee and country filters');

    const row = await page.$('[id$="--resultsTable"] tbody tr.sapMLIB');
    await row.click();
    await page.waitForFunction(() => document.querySelectorAll('[id$="--slicesTable"] tbody tr.sapMLIB').length === 5);
    await tab('LOA inputs');
    await page.waitForFunction(() => document.body.innerText.includes('demo-maternity-2'));
    await tab('Annual thresholds');
    await page.waitForFunction(() => document.body.innerText.includes('Qualifying days'));
    await tab('Evidence and rules');
    await page.waitForFunction(() => document.body.innerText.includes('Applied rule snapshot'));
    assert.ok((await body()).includes(jobId));
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.querySelectorAll('[id$="--slicesTable"] tbody tr.sapMLIB').length === 5);
    console.log('PASS employee detail tabs and direct-link reload');

    await button('View execution');
    await page.waitForFunction(() => location.hash.startsWith('#/executions/'));
    await page.waitForFunction(() => document.body.innerText.includes('Processed 5 employees'));
    assert.ok(!(await body()).includes('Eligibility periods'));
    await navigate('Rules');
    await page.waitForFunction(() => location.hash === '#/rules');
    await page.waitForFunction(() => document.body.innerText.includes('TT_MATERNITY'));
    const allowanceId = await page.evaluate(() => {
      const row = [...document.querySelectorAll('[id$="--rulesTable"] tr')].find(element => element.textContent.includes('TT_MATERNITY'));
      return [...row.querySelectorAll('input')].find(element => element.type === 'number').id;
    });
    await fill(`#${allowanceId}`, '200');
    await button('Save configuration');
    await page.waitForFunction(() => document.body.innerText.includes('Configuration saved.'));
    assert.equal((await (await fetch(api("/TimeTypes('TT_MATERNITY')"))).json()).thresholdDays, 200);
    console.log('PASS separate rule configuration and save');

    await fill(`#${allowanceId}`, '181');
    await navigate('Executions');
    await page.waitForFunction(() => location.hash === '' || location.hash === '#/');
    await button('New execution');
    await page.waitForFunction(() => document.body.innerText.includes('Save or discard configuration changes before calculating.'));
    await button('OK');
    await page.waitForSelector('[role="dialog"]', { hidden: true });
    await navigate('Rules');
    await page.waitForFunction(() => location.hash === '#/rules');
    await button('Discard changes');
    console.log('PASS pending configuration remains separate and blocks execution');

    await navigate('Executions');
    await page.waitForFunction(() => location.hash === '' || location.hash === '#/');
    await button('New execution');
    await page.waitForSelector('[role="dialog"]', { visible: true });
    const selectedScopeId = await page.evaluate(() => [...document.querySelectorAll('.sapMSegBBtn')]
      .find(element => element.textContent.trim() === 'Selected employees')?.id);
    assert.ok(selectedScopeId, 'Missing employee scope choice');
    await page.click(`#${selectedScopeId}`);
    await page.waitForSelector('[id$="--employeeIds-inner"]', { visible: true });
    await page.type('[id$="--employeeIds-inner"]', '181');
    await page.keyboard.press('Enter');
    await button('Start batch job');
    await page.waitForSelector('[role="dialog"]', { hidden: true });
    await page.waitForFunction(() => document.body.innerText.includes('Processed 1 employee: 1 successful, 0 failed.'), { timeout: 15000 });
    const selectedJob = await (await fetch(api(`/CalculationJobs(${new URL(page.url()).hash.split('/').at(-1)})`))).json();
    assert.equal(selectedJob.employeeScope, 'SELECTED');
    assert.equal(selectedJob.selectedEmployees, '181');
    console.log('PASS optional per-employee execution');
    await navigate('Rules');
    await page.waitForFunction(() => location.hash === '#/rules');

    const upload = async file => {
      await page.waitForSelector('input[type="file"]');
      await (await page.$('input[type="file"]')).uploadFile(file);
    };
    const importFile = path.join(__dirname, 'fixtures/time-type-import.csv');
    await button('Import CSV');
    await page.waitForSelector('[role="dialog"]', { visible: true });
    await upload(path.join(__dirname, 'fixtures/time-type-import.txt'));
    await page.waitForFunction(() => document.body.innerText.includes('Select a file with the .csv extension.'));
    await upload(importFile);
    await page.waitForFunction(() => document.querySelectorAll('[id$="--csvPreviewTable"] tbody tr.sapMLIB').length === 2);
    assert.equal((await (await fetch(api('/TimeTypes'))).json()).value.length, originalRules.length);
    await button('Cancel');
    await page.waitForSelector('[role="dialog"]', { hidden: true });
    assert.equal((await (await fetch(api('/TimeTypes'))).json()).value.length, originalRules.length);
    console.log('PASS CSV file validation, read-only preview and cancel');

    await button('Import CSV');
    await upload(importFile);
    await page.waitForFunction(() => document.querySelectorAll('[id$="--csvPreviewTable"] tbody tr.sapMLIB').length === 2);
    await button('Import rules');
    await page.waitForSelector('[role="dialog"]', { hidden: true });
    await page.waitForFunction(() => document.body.innerText.includes('CSV_IMPORT'));
    assert.equal((await (await fetch(api('/TimeTypes'))).json()).value.length, originalRules.length + 1);
    assert.equal((await (await fetch(api("/TimeTypes('TT_MATERNITY')"))).json()).name, 'Maternity, imported');
    console.log('PASS confirmed CSV merge/update');

    await button('Delete all rules');
    await page.waitForSelector('[role="alertdialog"]', { visible: true });
    await button('Cancel');
    await page.waitForSelector('[role="alertdialog"]', { hidden: true });
    assert.equal((await (await fetch(api('/TimeTypes'))).json()).value.length, originalRules.length + 1);
    await button('Delete all rules');
    await page.waitForSelector('[role="alertdialog"]', { visible: true });
    await button('Delete all rules');
    await page.waitForSelector('[role="alertdialog"]', { hidden: true });
    await page.waitForFunction(() => document.body.innerText.includes('No time-type rules are configured.'));
    assert.equal((await (await fetch(api('/TimeTypes'))).json()).value.length, 0);
    const historical = await (await fetch(api(`/CalculationJobs(${jobId})?$expand=rules,results`))).json();
    assert.equal(historical.rules.length, originalRules.length); assert.equal(historical.results.length, 5);
    console.log('PASS delete-all confirmation/cancel and preserved history');

    await button('Import CSV');
    await upload(path.join(__dirname, '../examples/time-type-rules.csv'));
    await page.waitForFunction(() => document.querySelectorAll('[id$="--csvPreviewTable"] tbody tr.sapMLIB').length === 4);
    await button('Import rules');
    await page.waitForSelector('[role="dialog"]', { hidden: true });
    await page.waitForFunction(() => document.body.innerText.includes('TT_MATERNITY'));
    console.log('PASS importing rules into an empty configuration');

    await page.setViewport({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.body.innerText.includes('TT_MATERNITY'));
    assert.equal(await page.evaluate(() => new Promise(resolve => sap.ui.require(['sap/ui/core/Element'], Element => {
      resolve(Element.getElementById(document.querySelector('[id$="--toolPage"]').id).getSideExpanded());
    }))), false);
    console.log('PASS mobile-width rule page');
    assert.deepEqual(errors, [], 'Browser emitted errors');
  } catch (error) {
    if (page) console.error('Browser failure:', page.url(), (await page.$eval('body', element => element.innerText)).slice(-2500));
    if (errors.length) console.error('Browser errors:', errors);
    throw error;
  } finally {
    try {
      const csv = 'code,name,rule,thresholdDays\n' + originalRules.map(rule => [rule.code, rule.name, rule.rule, rule.thresholdDays]
        .map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\n');
      assert.ok((await fetch(api('/deleteAllTimeTypeRules'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).ok, 'Could not reset demo rules after UI test');
      assert.ok((await fetch(api('/importTimeTypeRules'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csv }) })).ok, 'Could not restore original demo rules after UI test');
    } finally { await browser.close(); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
