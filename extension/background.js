/*
 * IntervAI — background service worker.
 *
 * Why this file exists (for learning):
 *  A Manifest V3 extension can have a background "service worker" — a small
 *  script that runs even when the popup is closed. We use it for ONE job:
 *  the right-click menu item "Prepare for this job with IntervAI".
 *
 *  How it works:
 *   1. When the extension is installed, we register a context-menu item that
 *      appears whenever the user selects text on any web page.
 *   2. When clicked, we save the selected text into chrome.storage.local
 *      under "pendingJobText" and try to open the popup.
 *   3. popup.js reads "pendingJobText" on startup, jumps to the Job Match
 *      tab and loads the text into the job-circular box.
 *
 *  Note: chrome.action.openPopup() needs Chrome 99+. If it fails (older
 *  Chrome), we set a badge "1" on the toolbar icon so the user knows to
 *  click it — the popup still picks up the saved text.
 */

const MENU_ID = 'intervai-prepare-job';

// Register the right-click menu item once, at install/update time.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Prepare for this job with IntervAI',
    contexts: ['selection'], // only show when text is selected
  });
});

// Handle the menu click: stash the selected text, then open the popup.
chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== MENU_ID) return;
  const selectedText = (info.selectionText || '').trim();
  if (!selectedText) return;

  await chrome.storage.local.set({
    pendingJobText: selectedText,
    pendingJobAt: Date.now(),
  });

  try {
    await chrome.action.openPopup();
  } catch (e) {
    // Fallback: badge the icon so the user clicks it manually.
    chrome.action.setBadgeText({ text: '1' });
    chrome.action.setBadgeBackgroundColor({ color: '#0f766e' });
  }
});
