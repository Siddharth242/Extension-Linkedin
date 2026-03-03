document.addEventListener('DOMContentLoaded', () => {
  // Navigation
  const navLinks = document.querySelectorAll('.sidebar a');
  const sections = document.querySelectorAll('.section');

  navLinks.forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      navLinks.forEach(l => l.classList.remove('active'));
      sections.forEach(s => s.classList.remove('active'));

      link.classList.add('active');
      const targetId = link.id.replace('nav-', 'section-');
      document.getElementById(targetId).classList.add('active');

      if (targetId === 'section-contacts') {
        renderContacts();
      } else if (targetId === 'section-campaigns') {
        renderCampaigns();
      }
    });
  });

  // Load Settings
  chrome.storage.local.get(['dailyLimit'], (result) => {
    if (result.dailyLimit) {
      document.getElementById('dailyLimit').value = result.dailyLimit;
    }
  });

  document.getElementById('saveSettingsBtn').addEventListener('click', () => {
    const dailyLimit = parseInt(document.getElementById('dailyLimit').value, 10);
    chrome.storage.local.set({ dailyLimit }, () => {
      alert('Settings saved!');
    });
  });

  // Create Campaign
  document.getElementById('createCampaignBtn').addEventListener('click', () => {
    const name = document.getElementById('campaignName').value.trim();
    const connectionMsg = document.getElementById('connectionMsg').value.trim();
    const followup1Msg = document.getElementById('followup1Msg').value.trim();
    const followup2Msg = document.getElementById('followup2Msg').value.trim();
    const csvDataRaw = document.getElementById('csvData').value.trim();

    if (!name || !csvDataRaw) {
      alert('Campaign name and CSV data are required.');
      return;
    }

    // Parse CSV
    Papa.parse(csvDataRaw, {
      header: true,
      skipEmptyLines: true,
      complete: function(results) {
        const contacts = [];
        const data = results.data;

        // Try to identify first name and URL columns
        if (data.length === 0) {
          alert('No valid data found in CSV.');
          return;
        }

        const headers = Object.keys(data[0]);
        const urlHeader = headers.find(h => h.toLowerCase().includes('url') || h.toLowerCase().includes('link'));
        const nameHeader = headers.find(h => h.toLowerCase().includes('first') || h.toLowerCase().includes('name'));

        if (!urlHeader) {
          alert('Could not identify a LinkedIn URL column. Make sure your CSV has a header with "url" or "link" in it.');
          return;
        }

        data.forEach(row => {
          let linkedinUrl = row[urlHeader];
          let firstName = nameHeader ? row[nameHeader] : 'there';

          if (linkedinUrl) {
            contacts.push({
              id: Date.now().toString() + Math.random().toString(36).substr(2, 5),
              campaignId: name,
              firstName: firstName.trim(),
              linkedinUrl: linkedinUrl.trim(),
              status: 'PENDING', // PENDING, SENT_REQUEST, ACCEPTED, SENT_FOLLOWUP_1, SENT_FOLLOWUP_2, REJECTED
              lastActionAt: null
            });
          }
        });

        if (contacts.length === 0) {
          alert('Could not extract any valid contacts from the CSV.');
          return;
        }

        const campaign = {
          id: name,
          name: name,
          connectionMsg,
          followup1Msg,
          followup2Msg,
          createdAt: Date.now(),
          status: 'ACTIVE' // ACTIVE, PAUSED
        };

        // Save to Chrome Storage
        chrome.storage.local.get(['campaigns', 'contacts'], (result) => {
          const campaigns = result.campaigns || [];
          const allContacts = result.contacts || [];

          campaigns.push(campaign);
          allContacts.push(...contacts);

          chrome.storage.local.set({ campaigns, contacts: allContacts }, () => {
            alert(`Campaign created with ${contacts.length} contacts!`);

            // Clear form
            document.getElementById('campaignName').value = '';
            document.getElementById('connectionMsg').value = '';
            document.getElementById('followup1Msg').value = '';
            document.getElementById('followup2Msg').value = '';
            document.getElementById('csvData').value = '';

            renderCampaigns();

            // Trigger background worker to start processing
            chrome.runtime.sendMessage({ action: "startProcessing" });
          });
        });
      },
      error: function(error) {
        alert('Error parsing CSV: ' + error.message);
      }
    });
  });

  // Initial render
  renderCampaigns();
});

function renderCampaigns() {
  const container = document.getElementById('activeCampaignsList');

  chrome.storage.local.get(['campaigns', 'contacts'], (result) => {
    const campaigns = result.campaigns || [];
    const contacts = result.contacts || [];

    if (campaigns.length === 0) {
      container.innerHTML = '<p>No active campaigns.</p>';
      return;
    }

    container.innerHTML = '';
    campaigns.forEach(campaign => {
      const campContacts = contacts.filter(c => c.campaignId === campaign.id);
      const pendingCount = campContacts.filter(c => c.status === 'PENDING').length;

      const div = document.createElement('div');
      div.className = 'campaign-card';

      const infoDiv = document.createElement('div');
      infoDiv.className = 'campaign-info';

      const h4 = document.createElement('h4');
      h4.textContent = campaign.name;
      infoDiv.appendChild(h4);

      const p1 = document.createElement('p');
      p1.textContent = `Total Contacts: ${campContacts.length} | Pending Requests: ${pendingCount}`;
      infoDiv.appendChild(p1);

      const p2 = document.createElement('p');
      p2.innerHTML = `Status: <strong>${campaign.status}</strong>`;
      infoDiv.appendChild(p2);

      div.appendChild(infoDiv);

      const btnDiv = document.createElement('div');

      const toggleBtn = document.createElement('button');
      toggleBtn.className = `btn ${campaign.status === 'ACTIVE' ? 'danger' : 'primary'}`;
      toggleBtn.textContent = campaign.status === 'ACTIVE' ? 'Pause' : 'Resume';
      toggleBtn.addEventListener('click', () => toggleCampaign(campaign.id));
      btnDiv.appendChild(toggleBtn);

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'btn danger';
      deleteBtn.textContent = 'Delete';
      deleteBtn.style.marginLeft = '10px';
      deleteBtn.addEventListener('click', () => deleteCampaign(campaign.id));
      btnDiv.appendChild(deleteBtn);

      div.appendChild(btnDiv);
      container.appendChild(div);
    });
  });
}

function renderContacts() {
  const tbody = document.getElementById('contactsList');

  chrome.storage.local.get(['contacts'], (result) => {
    const contacts = result.contacts || [];
    tbody.innerHTML = '';

    contacts.forEach(contact => {
      const tr = document.createElement('tr');

      const tdName = document.createElement('td');
      tdName.textContent = contact.firstName;
      tr.appendChild(tdName);

      const tdUrl = document.createElement('td');
      const aUrl = document.createElement('a');
      aUrl.href = contact.linkedinUrl;
      aUrl.target = '_blank';
      aUrl.textContent = 'Profile';
      tdUrl.appendChild(aUrl);
      tr.appendChild(tdUrl);

      const tdCamp = document.createElement('td');
      tdCamp.textContent = contact.campaignId;
      tr.appendChild(tdCamp);

      const tdStatus = document.createElement('td');
      const spanStatus = document.createElement('span');
      spanStatus.className = `status-badge status-${contact.status.toLowerCase().split('_')[0]}`;
      spanStatus.textContent = contact.status;
      tdStatus.appendChild(spanStatus);
      tr.appendChild(tdStatus);

      const tdDate = document.createElement('td');
      tdDate.textContent = contact.lastActionAt ? new Date(contact.lastActionAt).toLocaleString() : 'N/A';
      tr.appendChild(tdDate);

      tbody.appendChild(tr);
    });
  });
}

function toggleCampaign(id) {
  chrome.storage.local.get(['campaigns'], (result) => {
    const campaigns = result.campaigns || [];
    const camp = campaigns.find(c => c.id === id);
    if (camp) {
      camp.status = camp.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
      chrome.storage.local.set({ campaigns }, () => {
        renderCampaigns();
        if (camp.status === 'ACTIVE') {
          chrome.runtime.sendMessage({ action: "startProcessing" });
        }
      });
    }
  });
};

function deleteCampaign(id) {
  if (confirm('Are you sure you want to delete this campaign? All associated contacts will be deleted.')) {
    chrome.storage.local.get(['campaigns', 'contacts'], (result) => {
      const campaigns = (result.campaigns || []).filter(c => c.id !== id);
      const contacts = (result.contacts || []).filter(c => c.campaignId !== id);

      chrome.storage.local.set({ campaigns, contacts }, () => {
        renderCampaigns();
        if (document.getElementById('section-contacts').classList.contains('active')) {
          renderContacts();
        }
      });
    });
  }
};
