// Background Service Worker for LinkedIn Outreach Automator

let isProcessing = false;

// Alarms trigger periodically to check for tasks
chrome.alarms.create("checkQueue", { periodInMinutes: 1 });

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "checkQueue") {
    processQueue();
  }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "startProcessing") {
    processQueue();
    sendResponse({ status: "started" });
  } else if (request.action === "updateContactStatus") {
    updateContact(request.contactId, request.status);
    sendResponse({ status: "updated" });
  } else if (request.action === "recordDailyAction") {
    recordAction();
    sendResponse({ status: "recorded" });
  }
  return true;
});

async function getStorageData(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, resolve);
  });
}

async function updateContact(contactId, status) {
  const data = await getStorageData(['contacts']);
  const contacts = data.contacts || [];
  const contact = contacts.find(c => c.id === contactId);
  if (contact) {
    contact.status = status;
    contact.lastActionAt = Date.now();
    await chrome.storage.local.set({ contacts });
  }
}

async function recordAction() {
  const data = await getStorageData(['dailyActionCount', 'lastActionDate']);
  const today = new Date().toDateString();

  if (data.lastActionDate !== today) {
    await chrome.storage.local.set({ dailyActionCount: 1, lastActionDate: today });
  } else {
    await chrome.storage.local.set({ dailyActionCount: (data.dailyActionCount || 0) + 1 });
  }
}

async function processQueue() {
  if (isProcessing) return;
  isProcessing = true;

  try {
    const data = await getStorageData(['campaigns', 'contacts', 'dailyLimit', 'dailyActionCount', 'lastActionDate']);
    const limit = data.dailyLimit || 25;
    const today = new Date().toDateString();
    let dailyCount = 0;

    if (data.lastActionDate === today) {
      dailyCount = data.dailyActionCount || 0;
    }

    if (dailyCount >= limit) {
      console.log(`Daily limit of ${limit} reached. Pausing until tomorrow.`);
      isProcessing = false;
      return;
    }

    const activeCampaigns = (data.campaigns || []).filter(c => c.status === 'ACTIVE');
    if (activeCampaigns.length === 0) {
      isProcessing = false;
      return;
    }

    const contacts = data.contacts || [];
    let taskFound = false;

    // We prioritize checking acceptances and sending follow-ups over new requests to ensure warm leads are addressed first.

    // 1. Check for follow-ups (Status: SENT_REQUEST -> Check Acceptance; or ACCEPTED -> Send Followup 1; or SENT_FOLLOWUP_1 -> Send Followup 2)
    for (const campaign of activeCampaigns) {
      const followUpContact = findFollowUpTask(contacts, campaign);
      if (followUpContact) {
        await executeTask('CHECK_AND_FOLLOWUP', followUpContact.contact, campaign, followUpContact.actionType);
        taskFound = true;
        break; // Process one at a time to respect random delays
      }
    }

    if (!taskFound) {
      // 2. Check for Pending Connections (Send Initial Request)
      for (const campaign of activeCampaigns) {
        const pendingContact = contacts.find(c => c.campaignId === campaign.id && c.status === 'PENDING');
        if (pendingContact) {
          await executeTask('CONNECT', pendingContact, campaign);
          taskFound = true;
          break;
        }
      }
    }

    // Add random delay between actions if a task was found (3 to 10 minutes realistically, but 30s-60s for testing/simplicity)
    if (taskFound) {
      setTimeout(() => {
        isProcessing = false;
        processQueue(); // Check for next task after delay
      }, getRandomDelay(30000, 60000));
    } else {
      isProcessing = false;
    }

  } catch (err) {
    console.error("Error processing queue:", err);
    isProcessing = false;
  }
}

function findFollowUpTask(contacts, campaign) {
  const now = Date.now();
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

  for (let contact of contacts) {
    if (contact.campaignId !== campaign.id) continue;
    if (!contact.lastActionAt) continue;

    const timeSinceLastAction = now - contact.lastActionAt;

    // If we sent a request, we need to check if they accepted.
    // Let's check daily for acceptance.
    if (contact.status === 'SENT_REQUEST' && timeSinceLastAction > ONE_DAY_MS) {
      return { contact, actionType: 'CHECK_ACCEPTANCE' };
    }

    // If accepted, check if it's time for Follow-up 1 (after 1 day)
    if (contact.status === 'ACCEPTED' && timeSinceLastAction > ONE_DAY_MS && campaign.followup1Msg) {
      return { contact, actionType: 'SEND_FOLLOWUP_1' };
    }

    // If sent follow-up 1, check if it's time for Follow-up 2 (after 2 days from follow-up 1)
    if (contact.status === 'SENT_FOLLOWUP_1' && timeSinceLastAction > TWO_DAYS_MS && campaign.followup2Msg) {
      return { contact, actionType: 'SEND_FOLLOWUP_2' };
    }
  }

  return null;
}

async function executeTask(taskType, contact, campaign, followUpActionType = null) {
  console.log(`Executing ${taskType} for ${contact.firstName} (${contact.linkedinUrl})`);

  let targetUrl = contact.linkedinUrl;
  let actionData = {
    taskType,
    contactId: contact.id,
    firstName: contact.firstName,
    messageTemplate: "",
    followUpActionType
  };

  if (taskType === 'CONNECT') {
    actionData.messageTemplate = campaign.connectionMsg || "";
  } else if (taskType === 'CHECK_AND_FOLLOWUP') {
    // If checking acceptance, we might navigate to their profile or messages page.
    if (followUpActionType === 'SEND_FOLLOWUP_1') {
      actionData.messageTemplate = campaign.followup1Msg;
    } else if (followUpActionType === 'SEND_FOLLOWUP_2') {
      actionData.messageTemplate = campaign.followup2Msg;
    }
    // We'll navigate to their profile, the content script will check connection status and send messages if needed.
  }

  // Open a new tab or find an existing one
  let tabId = await findExistingLinkedInTab();

  if (!tabId) {
    const newTab = await chrome.tabs.create({ url: targetUrl, active: false });
    tabId = newTab.id;
  } else {
    await chrome.tabs.update(tabId, { url: targetUrl });
  }

  // Wait for tab to load using chrome.tabs.onUpdated
  await new Promise((resolve) => {
    chrome.tabs.onUpdated.addListener(function listener(tId, info) {
      if (tId === tabId && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        // Add a slight buffer after load to allow dynamic scripts to execute
        setTimeout(resolve, 2000);
      }
    });
    // Fallback in case the tab is already complete or event is missed
    setTimeout(() => {
        resolve();
    }, 10000);
  });

  try {
    // Execute content script action
    const response = await chrome.tabs.sendMessage(tabId, {
      action: "executeLinkedInTask",
      data: actionData
    });

    if (response && response.status === 'success') {
       console.log("Task executed successfully in tab.");
    } else {
       console.log("Task skipped or failed:", response);
    }
  } catch (err) {
    console.error("Could not send message to content script. Tab might have closed or not fully loaded:", err);
  }

  // Optionally close tab if we created it specifically for this, but for realism we'll leave it or re-use it.
  // We'll just update status based on what content script tells us via messages later.
}

async function findExistingLinkedInTab() {
  const tabs = await chrome.tabs.query({ url: "*://*.linkedin.com/*" });
  return tabs.length > 0 ? tabs[0].id : null;
}

function getRandomDelay(min, max) {
  return Math.floor(Math.random() * (max - min + 1) + min);
}

// Initial check when extension loads
processQueue();
