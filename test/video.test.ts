import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { Room } from '../src/models/Room.ts';
import { callArgs, camera, eventually, startApp, type TestApp } from './helpers.ts';

let app: TestApp;
let browser: Browser;

before(async () => {
  app = await startApp();
  browser = await chromium.launch({ channel: 'chrome', args: callArgs });
});
after(async () => {
  await browser?.close();
  await app?.stop();
});

const tile = (page: Page, name: string) => page.locator('.tile', { hasText: name });

// a picture that is really moving, not just a connection that says it is there
const moving = (page: Page, name: string) => eventually(async () => {
  const frames = () => tile(page, name).locator('video')
    .evaluate((video) => video.getVideoPlaybackQuality().totalVideoFrames);
  const before = await frames();
  await page.waitForTimeout(300);
  assert.ok(await frames() > before, `${name} is not moving`);
});

const inUse = (page: Page) => page.evaluate<string[]>(
  "window.tracks.filter((track) => track.readyState === 'live').map((track) => track.kind).sort()"
);

const noteIn = (page: Page, text: string) => page.locator('#messages .note', { hasText: text }).waitFor();

test('two people see each other in a video call', async () => {
  const [ada, bob] = await Promise.all([app.visit(browser, 'ada'), app.visit(browser, 'bob')]);
  await Promise.all([ada, bob].map((page) => page.addInitScript(camera)));
  await ada.fill('[name=username]', 'bob');
  await ada.click('text=Start chat');
  await ada.click('#call-button');
  await ada.click('#call-menu [data-kind=video]');

  // bob is still on the home page
  await bob.click('#accept');
  await bob.waitForURL(/room/);
  await Promise.all([moving(ada, 'bob'), moving(bob, 'ada')]);

  await bob.click('[data-do=camera]');
  await tile(ada, 'bob').locator('.avatar').waitFor();
  assert.deepEqual(await inUse(bob), ['audio']);
  await bob.click('[data-do=camera]');
  await moving(ada, 'bob');
  assert.deepEqual(await inUse(bob), ['audio', 'video']);

  // as if someone pulled out the plug
  await bob.evaluate("window.tracks.at(-1).stop(); window.tracks.at(-1).dispatchEvent(new Event('ended'));");
  await tile(ada, 'bob').locator('.avatar').waitFor();
  await bob.locator('#toast', { hasText: 'Your camera stopped' }).waitFor();

  await ada.fill('#input', 'can you hear me?');
  await ada.press('#input', 'Enter');
  await bob.locator('.bubble', { hasText: 'can you hear me?' }).waitFor();

  await bob.click('[data-do=leave]');
  await noteIn(ada, 'You started a video call');
  await noteIn(bob, 'ada started a video call');
  assert.equal(await ada.locator('#call').isVisible(), false);
  assert.deepEqual(await inUse(bob), []);
});

test('a live stream reaches people who never share their own camera', async () => {
  const room = await Room.create({ name: 'stage' });
  const [host, guest] = await Promise.all([app.visit(browser, 'carol'), app.visit(browser, 'dave')]);
  await host.addInitScript(camera);
  await guest.addInitScript({
    content: "navigator.mediaDevices.getUserMedia = () => { document.documentElement.dataset.asked = 'yes'; }"
  });
  await Promise.all([host, guest].map((page) => page.goto(`/room/${room.id}`)));
  await host.click('#call-button');
  await host.click('#call-menu [data-kind=live]');
  await guest.click('#call-bar button');
  await moving(guest, 'carol');
  assert.equal(await guest.locator('.tile').count(), 1);
  assert.equal(await guest.locator('html').getAttribute('data-asked'), null);
  await eventually(async () => assert.match(await host.locator('#call-info').textContent() ?? '', /1 watching/));

  await host.click('[data-do=leave]');
  await noteIn(guest, 'carol went live');
  assert.equal(await guest.locator('#call').isVisible(), false);
});
