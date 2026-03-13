class EmailFinderApp {
  constructor() {
    this.currentJobId = null;
    this.pollingInterval = null;
    this.sessionToken = localStorage.getItem("trykit_session_token") || "";
    this.currentJobId = localStorage.getItem("trykit_current_job_id");
    this.init();
  }

  init() {
    this.setupEventListeners();
    this.setupDragAndDrop();

    // Check for existing job
    if (this.currentJobId) {
      this.showProgress();
      this.startPolling(this.currentJobId);
    }
  }

  setupEventListeners() {
    const uploadArea = document.getElementById("uploadArea");
    const fileInput = document.getElementById("fileInput");
    const downloadBtn = document.getElementById("downloadBtn");
    const newUploadBtn = document.getElementById("newUploadBtn");
    const sessionTokenInput = document.getElementById("sessionToken");
    const cancelBtn = document.getElementById("cancelBtn");

    // Load saved token
    if (this.sessionToken) {
      sessionTokenInput.value = this.sessionToken;
    }

    uploadArea.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", (e) => this.handleFileSelect(e));
    downloadBtn.addEventListener("click", () => this.downloadResults());
    newUploadBtn.addEventListener("click", () => this.resetUpload());

    // Cancel process
    cancelBtn.addEventListener("click", () => this.cancelProcess());

    // Save token on change
    sessionTokenInput.addEventListener("input", (e) => {
      this.sessionToken = e.target.value.trim();
      localStorage.setItem("trykit_session_token", this.sessionToken);
    });
  }

  setupDragAndDrop() {
    const uploadArea = document.getElementById("uploadArea");

    uploadArea.addEventListener("dragover", (e) => {
      e.preventDefault();
      uploadArea.classList.add("drag-over");
    });

    uploadArea.addEventListener("dragleave", () => {
      uploadArea.classList.remove("drag-over");
    });

    uploadArea.addEventListener("drop", (e) => {
      e.preventDefault();
      uploadArea.classList.remove("drag-over");

      const files = e.dataTransfer.files;
      if (files.length > 0) {
        this.uploadFile(files[0]);
      }
    });
  }

  handleFileSelect(e) {
    const file = e.target.files[0];
    if (file) {
      this.uploadFile(file);
    }
  }

  async uploadFile(file) {
    // Validate file type
    const validTypes = [".xlsx", ".xls", ".csv"];
    const fileExt = file.name
      .substring(file.name.lastIndexOf("."))
      .toLowerCase();

    if (!validTypes.includes(fileExt)) {
      this.showError("Please upload a valid Excel or CSV file");
      return;
    }

    // Validate file size (50MB max)
    if (file.size > 50 * 1024 * 1024) {
      this.showError("File size must be less than 50MB");
      return;
    }

    const formData = new FormData();
    formData.append("file", file);
    formData.append("sessionToken", this.sessionToken);

    // Show loading state
    this.showProgress();
    this.updateProgress(0, "Uploading file...");

    try {
      const response = await fetch("/api/upload", {
        method: "POST",
        body: formData,
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Upload failed");
      }

      this.currentJobId = data.jobId;
      localStorage.setItem("trykit_current_job_id", data.jobId);
      this.startPolling(data.jobId);

      // Update progress with the data from response
      this.updateProgress(0, `Processing ${data.totalRecords} records...`);
      document.getElementById("processedCount").textContent =
        `0/${data.totalRecords}`;
    } catch (error) {
      this.showError(error.message);
      this.hideProgress();
    }
  }

  startPolling(jobId) {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
    }

    this.checkJobStatus(jobId);
    this.pollingInterval = setInterval(() => this.checkJobStatus(jobId), 2000);
  }

  async checkJobStatus(jobId) {
    try {
      const response = await fetch(`/api/job/${jobId}`);
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error);
      }

      // Pass the full data object to updateProgress
      this.updateProgress(
        data.progress,
        data.currentItem,
        data.processed,
        data.total,
      );

      if (data.status === "completed") {
        this.completeJob(data);
      } else if (data.status === "failed") {
        this.showError("Job failed to process");
        this.hideProgress();
      }
    } catch (error) {
      console.error("Error checking job status:", error);
    }
  }

  completeJob(data) {
    clearInterval(this.pollingInterval);
    localStorage.removeItem("trykit_current_job_id");
    this.hideProgress();
    this.showResults(data.results);
  }

  // Fixed updateProgress method - removed reference to undefined 'data'
  updateProgress(percentage, currentItem, processed, total) {
    const progressBar = document.getElementById("progressBar");
    const progressText = document.getElementById("progressText");
    const processedCount = document.getElementById("processedCount");
    const currentItemSpan = document.querySelector("#currentItem span");

    progressBar.style.width = `${percentage}%`;
    progressText.textContent = `${Math.round(percentage)}%`;

    // Update processed count if provided
    if (processed !== undefined && total !== undefined) {
      processedCount.textContent = `${processed}/${total}`;
    }

    // Update current item if provided
    if (currentItem && currentItemSpan) {
      if (currentItem.fullName && currentItem.domain) {
        currentItemSpan.textContent = `${currentItem.fullName} at ${currentItem.domain}`;
      } else {
        currentItemSpan.textContent = currentItem;
      }
    }
  }

  showResults(results) {
    const resultsSection = document.getElementById("resultsSection");
    const previewBody = document.getElementById("previewBody");

    // Calculate summary
    const total = results.length;
    const found = results.filter((r) => r.email).length;
    const notFound = total - found;

    document.getElementById("totalProcessed").textContent = total;
    document.getElementById("emailsFound").textContent = found;
    document.getElementById("notFound").textContent = notFound;

    // Populate preview table (show first 10 results)
    previewBody.innerHTML = results
      .slice(0, 10)
      .map(
        (result) => `
            <tr>
                <td>${result.serialNo || result.serialNumber || "N/A"}</td>
                <td>${result.fullName || ""}</td>
                <td>${result.domain || ""}</td>
                <td class="${result.email ? "email-found" : "email-not-found"}">
                    ${result.email || "Not found"}
                </td>
                <td>${result.status || "completed"}</td>
            </tr>
        `,
      )
      .join("");

    // If there are more than 10 results, show a message
    if (results.length > 10) {
      const showMoreRow = document.createElement("tr");
      showMoreRow.innerHTML = `<td colspan="5" style="text-align: center; color: #718096; padding: 1rem;">
                Showing first 10 of ${results.length} results. Download the full file to see all.
            </td>`;
      previewBody.appendChild(showMoreRow);
    }

    resultsSection.classList.remove("hidden");
  }

  async cancelProcess() {
    if (!this.currentJobId) return;

    if (!confirm("Are you sure you want to cancel the current process?")) {
      return;
    }

    try {
      const response = await fetch(`/api/job/${this.currentJobId}/cancel`, {
        method: "POST",
      });

      if (!response.ok) {
        throw new Error("Failed to cancel job");
      }

      this.showError("Process cancellation requested");
    } catch (error) {
      this.showError(error.message);
    }
  }

  async downloadResults() {
    if (!this.currentJobId) return;

    try {
      window.location.href = `/api/download/${this.currentJobId}`;
    } catch (error) {
      this.showError("Failed to download results");
    }
  }

  resetUpload() {
    this.currentJobId = null;
    localStorage.removeItem("trykit_current_job_id");
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
    }

    // Reset UI
    document.getElementById("resultsSection").classList.add("hidden");
    document.getElementById("errorMessage").classList.add("hidden");
    document.getElementById("progressSection").classList.add("hidden");
    document.getElementById("fileInput").value = "";

    // Reset progress bar
    document.getElementById("progressBar").style.width = "0%";
    document.getElementById("progressText").textContent = "0%";
    document.getElementById("processedCount").textContent = "0/0";
    document.querySelector("#currentItem span").textContent = "";
  }

  showProgress() {
    document.getElementById("progressSection").classList.remove("hidden");
    document.getElementById("resultsSection").classList.add("hidden");
    document.getElementById("errorMessage").classList.add("hidden");
  }

  hideProgress() {
    document.getElementById("progressSection").classList.add("hidden");
  }

  showError(message) {
    const errorDiv = document.getElementById("errorMessage");
    errorDiv.textContent = message;
    errorDiv.classList.remove("hidden");

    // Auto hide after 5 seconds
    setTimeout(() => {
      errorDiv.classList.add("hidden");
    }, 5000);
  }
}

// Initialize the app
document.addEventListener("DOMContentLoaded", () => {
  new EmailFinderApp();
});
