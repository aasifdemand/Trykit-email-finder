chrome.runtime.onInstalled.addListener(() => {
  console.log("Email Finder Extension installed");

  // Set default server URL
  chrome.storage.local.set({
    serverUrl: "http://localhost:3000",
  });
});

// Handle messages from popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "checkStatus") {
    fetch(`${request.serverUrl}/api/jobs`)
      .then((response) => response.ok)
      .then((ok) => sendResponse({ connected: ok }))
      .catch(() => sendResponse({ connected: false }));
    return true;
  }
});
