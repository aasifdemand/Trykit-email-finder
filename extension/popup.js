class EmailFinderExtension {
  constructor() {
    this.serverUrl = "";
    this.sessionToken = "";
    this.pollingIntervals = {};
    this.init();
  }

  async init() {
    await this.loadSettings();
    this.setupEventListeners();
    this.checkServerStatus();
    this.loadJobs();
  }

  async loadSettings() {
    const result = await chrome.storage.local.get(["serverUrl", "sessionToken"]);
    this.serverUrl = result.serverUrl || "http://localhost:3000";
    this.sessionToken = result.sessionToken || "";
    
    document.getElementById("serverUrl").value = this.serverUrl;
    document.getElementById("sessionToken").value = this.sessionToken;
  }

  setupEventListeners() {
    document.getElementById("uploadArea").addEventListener("click", () => {
      document.getElementById("fileInput").click();
    });

    document.getElementById("fileInput").addEventListener("change", (e) => {
      this.handleFileUpload(e.target.files[0]);
    });

    document.getElementById("refreshBtn").addEventListener("click", () => {
      this.loadJobs();
    });

    document.getElementById("settingsBtn").addEventListener("click", () => {
      document.getElementById("settingsPanel").classList.remove("hidden");
    });

    document.getElementById("saveSettingsBtn").addEventListener("click", () => {
      this.saveSettings();
    });

    document
      .getElementById("cancelSettingsBtn")
      .addEventListener("click", () => {
        document.getElementById("settingsPanel").classList.add("hidden");
      });
  }

  async saveSettings() {
    const newUrl = document.getElementById("serverUrl").value.trim();
    const newToken = document.getElementById("sessionToken").value.trim();
    
    if (newUrl) {
      this.serverUrl = newUrl;
      this.sessionToken = newToken;
      await chrome.storage.local.set({ 
        serverUrl: newUrl,
        sessionToken: newToken 
      });
      document.getElementById("settingsPanel").classList.add("hidden");
      this.checkServerStatus();
      this.loadJobs();
    }
  }

  async checkServerStatus() {
    const indicator = document.getElementById("statusIndicator");
    const text = document.getElementById("statusText");

    try {
      const response = await fetch(`${this.serverUrl}/api/jobs`, {
        method: "GET",
        headers: { "Content-Type": "application/json" },
      });

      if (response.ok) {
        indicator.className = "status-indicator status-connected";
        text.textContent = "Connected to server";
      } else {
        throw new Error("Server not responding");
      }
    } catch (error) {
      indicator.className = "status-indicator status-disconnected";
      text.textContent = "Disconnected from server";
    }
  }

  async handleFileUpload(file) {
    if (!file) return;

    const formData = new FormData();
    formData.append("file", file);
    formData.append("sessionToken", this.sessionToken);

    try {
      const response = await fetch(`${this.serverUrl}/api/upload`, {
        method: "POST",
        body: formData,
      });

      const data = await response.json();

      if (response.ok) {
        this.showNotification("File uploaded successfully!", "success");
        this.startPolling(data.jobId);
        this.loadJobs();
      } else {
        this.showNotification(data.error || "Upload failed", "error");
      }
    } catch (error) {
      this.showNotification("Failed to upload file", "error");
    }
  }

  async loadJobs() {
    try {
      const response = await fetch(`${this.serverUrl}/api/jobs`);
      const jobs = await response.json();

      const jobsList = document.getElementById("jobsList");

      if (jobs.length === 0) {
        jobsList.innerHTML =
          '<div style="text-align: center; padding: 20px; color: #a0aec0;">No jobs yet</div>';
        return;
      }

      jobsList.innerHTML = jobs
        .map((job) => this.createJobElement(job))
        .join("");

      // Start polling for active jobs
      jobs.forEach((job) => {
        if (job.status === "processing" || job.status === "pending") {
          this.startPolling(job.id);
        }
      });

      // Add event listeners to job buttons
      jobs.forEach((job) => {
        const viewBtn = document.getElementById(`view-${job.id}`);
        const cancelBtn = document.getElementById(`cancel-${job.id}`);

        if (viewBtn) {
          viewBtn.addEventListener("click", () => this.viewJob(job.id));
        }

        if (cancelBtn) {
          cancelBtn.addEventListener("click", () => this.cancelJob(job.id));
        }
      });
    } catch (error) {
      console.error("Error loading jobs:", error);
    }
  }

  createJobElement(job) {
    const statusClass =
      {
        processing: "status-processing",
        pending: "status-processing",
        completed: "status-completed",
        failed: "status-failed",
        cancelled: "status-failed",
      }[job.status] || "";

    return `
            <div class="job-item" id="job-${job.id}">
                <div class="job-header">
                    <span class="job-name">${job.fileName || "Untitled"}</span>
                    <span class="job-status ${statusClass}">${job.status}</span>
                </div>
                <div class="job-progress">
                    <span>${job.processed}/${job.total}</span>
                    <div class="progress-bar">
                        <div class="progress-fill" style="width: ${job.progress}%"></div>
                    </div>
                    <span>${job.progress}%</span>
                </div>
                <div class="job-actions">
                    ${
                      job.status === "completed"
                        ? `<button class="btn btn-primary" id="view-${job.id}">📥 Download</button>`
                        : ""
                    }
                    ${
                      job.status === "processing" || job.status === "pending"
                        ? `<button class="btn btn-danger" id="cancel-${job.id}">⏹️ Cancel</button>`
                        : ""
                    }
                </div>
            </div>
        `;
  }

  startPolling(jobId) {
    if (this.pollingIntervals[jobId]) {
      clearInterval(this.pollingIntervals[jobId]);
    }

    this.pollingIntervals[jobId] = setInterval(async () => {
      try {
        const response = await fetch(`${this.serverUrl}/api/job/${jobId}`);
        const job = await response.json();

        // Update job element if it exists
        const jobElement = document.getElementById(`job-${jobId}`);
        if (jobElement) {
          const progressFill = jobElement.querySelector(".progress-fill");
          const progressText = jobElement.querySelector(
            ".job-progress span:first-child",
          );

          if (progressFill) {
            progressFill.style.width = `${job.progress}%`;
          }

          if (progressText) {
            progressText.textContent = `${job.processed}/${job.total}`;
          }

          // If job completed, update status and stop polling
          if (job.status === "completed") {
            clearInterval(this.pollingIntervals[jobId]);
            delete this.pollingIntervals[jobId];
            this.loadJobs(); // Reload all jobs
          }
        }
      } catch (error) {
        console.error(`Error polling job ${jobId}:`, error);
      }
    }, 2000);
  }

  async viewJob(jobId) {
    window.open(`${this.serverUrl}/api/download/${jobId}`, "_blank");
  }

  async cancelJob(jobId) {
    try {
      const response = await fetch(
        `${this.serverUrl}/api/job/${jobId}/cancel`,
        {
          method: "POST",
        },
      );

      if (response.ok) {
        this.showNotification("Job cancelled", "success");
        this.loadJobs();
      }
    } catch (error) {
      this.showNotification("Failed to cancel job", "error");
    }
  }

  showNotification(message, type) {
    // You could implement a toast notification here
    console.log(`${type}: ${message}`);
  }
}

// Initialize extension
document.addEventListener("DOMContentLoaded", () => {
  new EmailFinderExtension();
});
