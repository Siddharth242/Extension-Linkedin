// Content Script for executing actions on LinkedIn profiles

// Function to replace variables in message
function formatMessage(template, firstName) {
  return template.replace(/{first_name}/g, firstName);
}

// Function to wait for an element to appear in DOM
async function waitForElement(selector, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const el = document.querySelector(selector);
    if (el) return el;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return null;
}

// Function to simulate random human delay
async function humanDelay(min = 1000, max = 3000) {
  const delay = Math.floor(Math.random() * (max - min + 1) + min);
  await new Promise(resolve => setTimeout(resolve, delay));
}

// Helper to simulate a click
function simulateClick(element) {
  const event = new MouseEvent('click', {
    view: window,
    bubbles: true,
    cancelable: true
  });
  element.dispatchEvent(event);
}

// Main handler for tasks from background script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "executeLinkedInTask") {
    console.log("Received task from background:", request.data);
    handleTask(request.data)
      .then(() => sendResponse({ status: 'success' }))
      .catch((err) => {
        console.error("Task failed:", err);
        sendResponse({ status: 'error', message: err.message });
      });
    return true; // Keep channel open for async response
  }
});

async function handleTask(data) {
  const { taskType, contactId, firstName, messageTemplate, followUpActionType } = data;

  if (taskType === 'CONNECT') {
    await sendConnectionRequest(contactId, firstName, messageTemplate);
  } else if (taskType === 'CHECK_AND_FOLLOWUP') {
    if (followUpActionType === 'CHECK_ACCEPTANCE') {
      await checkConnectionAcceptance(contactId);
    } else if (followUpActionType === 'SEND_FOLLOWUP_1') {
      await sendFollowUpMessage(contactId, firstName, messageTemplate, 'SENT_FOLLOWUP_1');
    } else if (followUpActionType === 'SEND_FOLLOWUP_2') {
      await sendFollowUpMessage(contactId, firstName, messageTemplate, 'SENT_FOLLOWUP_2');
    }
  }
}

// Subtask: Send Connection Request
async function sendConnectionRequest(contactId, firstName, template) {
  await humanDelay(2000, 4000); // Wait for profile to load fully

  // Try to find the primary 'Connect' button (sometimes hidden under 'More')
  let connectBtn = document.querySelector('button[aria-label^="Invite"][aria-label*="to connect"]');
  if (!connectBtn) {
    connectBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.innerText.includes('Connect'));
  }

  if (!connectBtn) {
    // Check if it's under the "More" dropdown
    const moreBtn = document.querySelector('button[aria-label="More actions"]');
    if (moreBtn) {
      simulateClick(moreBtn);
      await humanDelay();
      const dropdownConnectBtn = Array.from(document.querySelectorAll('div[role="button"], span')).find(el => el.innerText.includes('Connect'));
      if (dropdownConnectBtn) {
        simulateClick(dropdownConnectBtn);
        await humanDelay();
      } else {
         console.log("Connect button not found anywhere.");
         chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "SKIPPED_NO_CONNECT_BTN" });
         return; // User might already be connected, or button unavailable (e.g., Creator Mode "Follow")
      }
    } else {
       console.log("More button not found.");
       chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "SKIPPED_NO_CONNECT_BTN" });
       return;
    }
  } else {
    simulateClick(connectBtn);
    await humanDelay();
  }

  // Handle the connection modal (Add a note)
  const addNoteBtn = await waitForElement('button[aria-label="Add a note"]');
  if (addNoteBtn) {
    simulateClick(addNoteBtn);
    await humanDelay();

    const textArea = await waitForElement('textarea[name="message"], textarea#custom-message');
    if (textArea && template) {
      const msg = formatMessage(template, firstName);
      textArea.value = msg;
      textArea.dispatchEvent(new Event('input', { bubbles: true }));
      await humanDelay(1000, 2500); // Simulate typing time
    }

    const sendBtn = await waitForElement('button[aria-label="Send invitation"], button[aria-label="Send"]');
    if (sendBtn) {
      simulateClick(sendBtn);
      await humanDelay();

      // Update background script
      chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "SENT_REQUEST" });
      chrome.runtime.sendMessage({ action: "recordDailyAction" });
    } else {
      console.log("Send invitation button not found.");
      chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "FAILED_SEND_BTN" });
    }
  } else {
    // Some connections might not allow adding a note, or we hit a limit, or it sent immediately
    console.log("Add note button not found. Might have been sent immediately or blocked.");
    chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "SKIPPED_NO_NOTE_BTN" });
  }
}

// Subtask: Check Connection Acceptance
async function checkConnectionAcceptance(contactId) {
  await humanDelay(2000, 4000);

  // If we are on the profile page, check if the "Message" button exists or if relationship is "1st" degree.
  const degreeBadge = document.querySelector('.dist-value, span.pv-text-details__separator ~ span');
  const messageBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.innerText.includes('Message'));

  let isConnected = false;

  if (degreeBadge && degreeBadge.innerText.includes('1st')) {
    isConnected = true;
  } else if (messageBtn && !messageBtn.innerText.includes('Pending')) {
    // If there's a primary Message button, they usually accepted. If it's "Pending", they haven't.
    isConnected = true;
  }

  if (isConnected) {
    chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "ACCEPTED" });
  } else {
    // They haven't accepted yet. Update lastActionAt so we wait another 24h
    console.log("Not accepted yet. Will check again tomorrow.");
    chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "SENT_REQUEST" });
  }
}

// Subtask: Send Follow Up Message
async function sendFollowUpMessage(contactId, firstName, template, nextStatus) {
  await humanDelay(2000, 4000);

  // Click "Message" button on their profile
  let messageBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.innerText.includes('Message'));
  if (messageBtn) {
    simulateClick(messageBtn);
    await humanDelay(2000, 3000);

    // Wait for messaging chat window to open
    const messageInput = await waitForElement('div[role="textbox"]');
    if (messageInput && template) {
      const msg = formatMessage(template, firstName);

      // Focus and insert text using execCommand for contenteditable
      messageInput.focus();
      document.execCommand('insertText', false, msg);

      await humanDelay(2000, 3500); // Simulate typing time

      const sendBtn = await waitForElement('button.msg-form__send-button, button[type="submit"]');
      if (sendBtn && !sendBtn.disabled) {
        simulateClick(sendBtn);
        await humanDelay();

        // Update status to mark follow-up as sent
        chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: nextStatus });
        chrome.runtime.sendMessage({ action: "recordDailyAction" });
      } else {
        console.log("Send button disabled or not found in message modal.");
        chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "FAILED_MSG_SEND" });
      }
    } else {
      console.log("Message input not found.");
      chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "FAILED_MSG_INPUT" });
    }
  } else {
     console.log("Message button not found on profile. Perhaps they disconnected or UI changed.");
     chrome.runtime.sendMessage({ action: "updateContactStatus", contactId: contactId, status: "SKIPPED_NO_MSG_BTN" });
  }
}
