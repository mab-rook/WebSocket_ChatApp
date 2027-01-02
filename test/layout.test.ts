import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { Message } from '../src/models/Message.ts';
import { Room } from '../src/models/Room.ts';
import { User } from '../src/models/User.ts';
import { eventually, startApp, type TestApp } from './helpers.ts';

let app: TestApp;
let browser: Browser;

before(async () => {
  app = await startApp();
  browser = await chromium.launch({ channel: 'chrome' });
});
after(async () => {
  await browser?.close();
  await app?.stop();
});

async function openRoom(page: Page, name: string) {
  const room = await Room.findOne({ name }) ?? await Room.create({ name });
  await page.goto(`/room/${room.id}`);
  await eventually(async () => assert.equal(await page.locator('#status').textContent(), ''));
}

test('a phone shows the list or the chat, one at a time', async () => {
  const phone = await app.visit(browser, 'ada', {
    viewport: { width: 375, height: 667 },
    hasTouch: true,
    isMobile: true
  });
  const showing = async () => ({
    list: await phone.locator('.sidebar').isVisible(),
    pane: await phone.locator('.pane').isVisible()
  });
  // nothing to list yet, so it starts with the forms
  assert.deepEqual(await showing(), { list: false, pane: true });

  await openRoom(phone, 'phone');
  assert.deepEqual(await showing(), { list: false, pane: true });
  await phone.fill('#input', 'one');
  await phone.press('#input', 'Enter');
  assert.equal(await phone.inputValue('#input'), 'one\n');

  await phone.click('.back');
  await phone.waitForURL(/\/$/);
  assert.deepEqual(await showing(), { list: true, pane: false });
  await phone.click('text=New');
  await phone.fill('[name=username]', 'nobody');
  await phone.click('text=Start chat');
  await phone.locator('.error').waitFor();
  assert.deepEqual(await showing(), { list: false, pane: true });
});

test('messages are grouped by day, person and time', async () => {
  const page = await app.visit(browser, 'bob');
  const sender = await User.findOne({ username: 'bob' }).orFail();
  const other = await User.findOne({ username: 'ada' }).orFail();
  const room = await Room.create({ name: 'groups' });
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const at = (minutes: number) => new Date(noon.getTime() + minutes * 60_000);
  const yesterday = -24 * 60;
  await Message.insertMany([
    { content: 'first', sender, timestamp: at(yesterday) },
    { content: 'right after', sender, timestamp: at(yesterday + 2) },
    { content: 'next day', sender, timestamp: at(0) },
    { content: 'someone else', sender: other, timestamp: at(1) },
    { content: 'much later', sender: other, timestamp: at(30) }
  ].map((message) => ({ ...message, room })));

  await openRoom(page, 'groups');
  const items = await page.locator('#messages li').all();
  assert.deepEqual(await Promise.all(items.map(async (item) => ({
    text: await item.locator('p').textContent(),
    day: await item.locator('.day').allTextContents(),
    // a repeated one is clipped to a pixel, so screen readers still get it
    heading: (await item.locator('.heading').boundingBox())!.height > 1
  }))), [
    { text: 'first', day: ['Yesterday'], heading: true },
    { text: 'right after', day: [], heading: false },
    { text: 'next day', day: ['Today'], heading: true },
    { text: 'someone else', day: [], heading: true },
    { text: 'much later', day: [], heading: true }
  ]);
});

test('a half written message is still there after a look at another room', async () => {
  const page = await app.visit(browser, 'carol');
  await openRoom(page, 'drafts');
  await page.fill('#input', 'half a thou');
  await openRoom(page, 'elsewhere');
  assert.equal(await page.inputValue('#input'), '');
  await openRoom(page, 'drafts');
  assert.equal(await page.inputValue('#input'), 'half a thou');

  await page.press('#input', 'Enter');
  await page.locator('#messages p', { hasText: 'half a thou' }).waitFor();
  await openRoom(page, 'drafts');
  assert.equal(await page.inputValue('#input'), '');
});
