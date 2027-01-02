import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { Room } from '../src/models/Room.ts';
import { eventually, startApp, type TestApp } from './helpers.ts';

let app: TestApp;
let browser: Browser;
let ada: Page;
let bob: Page;

const phone = { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true };
const bubble = (page: Page, text: string) => page.locator('#messages .bubble', { hasText: text });
const texts = (page: Page) => page.locator('#messages .bubble > p').allTextContents();

async function say(page: Page, text: string) {
  await page.fill('#input', text);
  await page.press('#input', 'Enter');
  await bubble(page, text).waitFor();
}

async function choose(page: Page, text: string, action: string) {
  const item = page.locator('#messages li', { has: page.locator('.bubble > p', { hasText: text }) });
  await item.hover();
  await item.locator('.more').click();
  await page.click(`#message-menu [data-action=${action}]`);
}

before(async () => {
  app = await startApp();
  browser = await chromium.launch({ channel: 'chrome' });
  [ada, bob] = await Promise.all([app.visit(browser, 'ada'), app.visit(browser, 'bob', phone)]);
  const room = await Room.create({ name: 'editing' });
  await Promise.all([ada, bob].map(async (page) => {
    await page.goto(`/room/${room.id}`);
    await eventually(async () => assert.equal(await page.locator('#status').textContent(), ''));
  }));
});
after(async () => {
  await browser?.close();
  await app?.stop();
});

test('an edited message changes for everyone and keeps the draft', async () => {
  await say(ada, 'see you at sevn');
  await ada.fill('#input', 'half a thought');
  await choose(ada, 'see you at sevn', 'edit');
  assert.equal(await ada.inputValue('#input'), 'see you at sevn');
  await ada.fill('#input', 'see you at seven');
  await ada.press('#input', 'Enter');

  await bubble(bob, 'see you at seven').locator('.edited').waitFor();
  assert.deepEqual(await texts(bob), ['see you at seven']);
  assert.equal(await ada.inputValue('#input'), 'half a thought');
  await ada.fill('#input', '');
});

test('arrow up edits the last message and escape gives up', async () => {
  await ada.press('#input', 'ArrowUp');
  assert.equal(await ada.inputValue('#input'), 'see you at seven');
  await ada.press('#input', 'Escape');
  assert.equal(await ada.inputValue('#input'), '');
  assert.equal(await ada.locator('#context').isVisible(), false);
});

test('the message options work without a mouse', async () => {
  const more = ada.locator('#messages .more');
  const chosen = () => ada.locator(':focus').getAttribute('data-action');
  await more.focus();
  await ada.keyboard.press('Enter');
  const order = [await chosen()];
  for (const key of ['ArrowDown', 'Tab', 'ArrowDown', 'ArrowDown', 'ArrowUp']) {
    await ada.keyboard.press(key);
    order.push(await chosen());
  }
  assert.deepEqual(order, ['reply', 'edit', 'copy', 'delete', 'reply', 'delete']);
  await ada.keyboard.press('Escape');
  assert.equal(await ada.locator('#message-menu').isVisible(), false);
  assert.equal(await more.evaluate((button) => button.matches(':focus')), true);
});

test('a tap on a phone opens the options, a reply carries the original', async () => {
  await bubble(bob, 'see you at seven').tap();
  const menu = bob.locator('#message-menu');
  assert.equal(await menu.locator('[data-action=edit]').isVisible(), false);
  assert.equal(await menu.locator('[data-action=delete]').isVisible(), false);
  await menu.locator('[data-action=reply]').tap();
  await bob.fill('#input', 'fine by me');
  await bob.tap('#form button');

  const quote = bubble(ada, 'fine by me').locator('.quote');
  assert.equal(await quote.locator('strong').textContent(), 'ada');
  assert.equal(await quote.locator('span').textContent(), 'see you at seven');
});

test('a deleted message is gone everywhere, quotes included', async () => {
  await choose(ada, 'see you at seven', 'delete');
  await ada.click('#confirm [value=no]');
  assert.equal((await texts(ada))[0], 'see you at seven');
  await choose(ada, 'see you at seven', 'delete');
  await ada.click('#confirm [value=yes]');

  for (const page of [ada, bob]) {
    await eventually(async () => assert.deepEqual(await texts(page), ['Message deleted', 'fine by me']));
    assert.equal(await page.locator('.quote span').textContent(), 'Message deleted');
    assert.ok(!(await page.locator('#log').innerText()).includes('see you at seven'));
  }
});
