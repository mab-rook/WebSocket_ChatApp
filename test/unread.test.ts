import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { eventually, startApp, type TestApp } from './helpers.ts';

let app: TestApp;
let browser: Browser;
let ada: Page;
let bob: Page;

async function say(page: Page, text: string) {
  await page.fill('#input', text);
  await page.press('#input', 'Enter');
}

// there is only the one chat, so its badge holds the total as well
const showing = (page: Page, unread: string, title: string) => eventually(async () => {
  const badge = page.locator('#chats .badge');
  assert.equal(await badge.isVisible() ? await badge.textContent() : '', unread);
  assert.equal(await page.title(), title);
});

const scroll = (page: Page, top: number) =>
  page.locator('#log').evaluate((log, top) => { log.scrollTop = top; }, top);

// Chrome keeps every page visible when it runs headless, so say otherwise
const setHidden = (page: Page, value: boolean) =>
  page.locator('html').evaluate(({ ownerDocument }, value) => {
    Object.defineProperty(ownerDocument, 'hidden', { configurable: true, value });
    ownerDocument.dispatchEvent(new Event('visibilitychange'));
  }, value);

before(async () => {
  app = await startApp();
  browser = await chromium.launch({ channel: 'chrome' });
  [ada, bob] = await Promise.all([app.visit(browser, 'ada'), app.visit(browser, 'bob')]);
});
after(async () => {
  await browser?.close();
  await app?.stop();
});

const preview = (page: Page) => page.locator('#chats .row-last').textContent();

test('a new chat shows up on the home page with its count', async () => {
  await ada.fill('[name=username]', 'bob');
  await ada.click('text=Start chat');
  await ada.waitForURL(/room/);
  await say(ada, 'one');
  await say(ada, 'two');

  await showing(bob, '2', '(2) Chats - Chat App');
  assert.equal(await bob.locator('#chats .row-name').textContent(), 'ada');
  await eventually(async () => assert.equal(await preview(bob), 'two'));
  await eventually(async () => assert.equal(await preview(ada), 'You: two'));
});

test('the count follows to other rooms and clears once the chat is opened', async () => {
  await bob.fill('[name=name]', 'general');
  await bob.click('text=Create room');
  await showing(bob, '2', '(2) general - Chat App');

  await bob.click('#chats a');
  await showing(bob, '', 'ada - Chat App');
  // the count hides at once, but is only reported as read when everything is in
  await eventually(async () => assert.equal(await bob.locator('#status').textContent(), ''));
  await bob.goto('/');
  await showing(bob, '', 'Chats - Chat App');
});

test('messages are unread until the page is looked at', async () => {
  await bob.click('#chats a');
  await eventually(async () => assert.equal(await bob.locator('#status').textContent(), ''));
  await say(ada, 'while looking');
  await bob.locator('#messages p', { hasText: 'while looking' }).waitFor();
  await showing(bob, '', 'ada - Chat App');

  await setHidden(bob, true);
  await say(ada, 'while away');
  await showing(bob, '1', '(1) ada - Chat App');
  await setHidden(bob, false);
  await showing(bob, '', 'ada - Chat App');
});

test('messages are unread while scrolled up', async () => {
  await say(ada, 'long '.repeat(390));
  await bob.locator('#messages p', { hasText: 'long' }).waitFor();
  await scroll(bob, 0);
  await say(ada, 'below the fold');
  await showing(bob, '1', '(1) ada - Chat App');
  await scroll(bob, 1e6);
  await showing(bob, '', 'ada - Chat App');
});
