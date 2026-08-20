import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const SCRATCH_DIR = 'C:/Users/jkuerth/.gemini/antigravity/brain/88d54e10-c34a-4e8b-a438-adb975b7361c/scratch';
const STATE_PATH = path.join(SCRATCH_DIR, 'state.json');

async function sendCode() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  console.log('Navigating to https://qa.sulvo.com/api ...');
  await page.goto('https://qa.sulvo.com/api');

  console.log('Waiting for Cloudflare Access login page...');
  await page.waitForSelector('input[type="email"]');

  console.log('Entering email jerrod@arative.com...');
  await page.fill('input[type="email"]', 'jerrod@arative.com');

  console.log('Clicking "Send login code"...');
  await page.click('button[type="submit"]');

  console.log('Waiting for verification code input page to load...');
  await page.waitForTimeout(3000); // Wait 3 seconds for transit/email submission

  // Let's capture the state/cookies
  const cookies = await context.cookies();
  const url = page.url();
  
  // Save current state so the next script invocation can resume and submit the code
  const state = {
    url,
    cookies
  };

  fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));

  console.log('Verification code email has been requested successfully!');
  console.log('Current URL:', url);
  console.log('State saved. Please retrieve the code from your inbox.');

  await browser.close();
}

sendCode().catch(err => {
  console.error('Error sending code:', err);
  process.exit(1);
});
