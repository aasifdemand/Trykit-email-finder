const express = require("express");
const multer = require("multer");
const XLSX = require("xlsx");
const ExcelJS = require("exceljs");
const axios = require("axios");
const cors = require("cors");
const path = require("path");
const fs = require("fs").promises;
const fsSync = require("fs");
const { v4: uuidv4 } = require("uuid");
const cron = require("node-cron");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static("public"));

// Create required directories
const dirs = ["uploads", "results", "jobs", "temp"];
dirs.forEach((dir) => {
  const dirPath = path.join(__dirname, dir);
  if (!fsSync.existsSync(dirPath)) {
    fsSync.mkdirSync(dirPath, { recursive: true });
  }
});

// Job persistence file
const JOBS_FILE = path.join(__dirname, "jobs", "active-jobs.json");

// Configure multer for file upload
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, path.join(__dirname, "uploads"));
  },
  filename: function (req, file, cb) {
    const uniqueId = uuidv4();
    cb(null, uniqueId + "-" + file.originalname);
  },
});

const upload = multer({
  storage: storage,
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/csv",
    ];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Invalid file type. Please upload Excel or CSV file."));
    }
  },
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB limit
  },
});

// Session token from environment
const SESSION_TOKEN = process.env.SESSION_TOKEN;

// Load jobs from file on startup
async function loadJobs() {
  try {
    const data = await fs.readFile(JOBS_FILE, "utf8").catch(() => "{}");
    return JSON.parse(data);
  } catch (error) {
    console.error("Error loading jobs:", error);
    return {};
  }
}

// Save jobs to file
async function saveJobs(jobs) {
  try {
    await fs.writeFile(JOBS_FILE, JSON.stringify(jobs, null, 2));
  } catch (error) {
    console.error("Error saving jobs:", error);
  }
}

// Initialize jobs store
let jobs = {};

// Load jobs on startup
loadJobs().then((loadedJobs) => {
  jobs = loadedJobs;
  console.log(`Loaded ${Object.keys(jobs).length} jobs from persistence`);

  // Resume incomplete jobs
  resumeIncompleteJobs();
});

// Resume incomplete jobs on startup
async function resumeIncompleteJobs() {
  const incompleteJobs = Object.values(jobs).filter(
    (job) => job.status === "processing" || job.status === "pending",
  );

  console.log(`Found ${incompleteJobs.length} incomplete jobs to resume`);

  for (const job of incompleteJobs) {
    console.log(`Resuming job ${job.id}`);
    job.status = "processing";
    await saveJobs(jobs);

    // Continue processing from where it left off
    processJob(job.id).catch((error) => {
      console.error(`Error resuming job ${job.id}:`, error);
    });
  }
}

// Helper function to update job
async function updateJob(jobId, updates) {
  if (jobs[jobId]) {
    jobs[jobId] = {
      ...jobs[jobId],
      ...updates,
      lastUpdated: new Date().toISOString(),
    };
    await saveJobs(jobs);
  }
}

// Helper function to poll for email result
async function pollForEmail(jobId, fullName, domain, sessionToken) {
  const maxAttempts = 30;
  const pollInterval = 2000;
  const token = sessionToken || SESSION_TOKEN;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await axios.get("https://api.trykitt.ai/job", {
        params: { id: jobId },
        headers: {
          authority: "api.trykitt.ai",
          accept: "application/json, text/plain, */*",
          origin: "https://admin.trykitt.ai",
          referer: "https://admin.trykitt.ai/",
          "user-agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "x-truly-session-token": token,
        },
      });

      const data = response.data;
      if (Array.isArray(data) && data.length > 0) {
        const jobData = data[0];
        const status = jobData.status;

        if (status === "completed") {
          const results = jobData.results || {};
          const email = results.email;

          return {
            success: true,
            email: email && email !== "no-results-found" ? email : "",
            fullName,
            domain,
            status: "completed",
          };
        } else if (status === "failed") {
          return {
            success: false,
            email: "",
            fullName,
            domain,
            status: "failed",
            error: jobData.outcome || "Unknown error",
          };
        }
      }
    } catch (error) {
      console.error(`Error polling job ${jobId}:`, error.message);
    }

    await new Promise((resolve) => setTimeout(resolve, pollInterval));
  }

  return {
    success: false,
    email: "",
    fullName,
    domain,
    status: "timeout",
    error: "Timeout waiting for results",
  };
}

// Helper function to find a single email
async function findEmail(fullName, domain, sessionToken) {
  const token = sessionToken || SESSION_TOKEN;
  try {
    const response = await axios.post(
      "https://api.trykitt.ai/job/find_email",
      {
        domain: domain,
        fastMode: false,
        fullName: fullName,
        customData: "",
        callbackURL: "",
        companyName: "",
        callbackType: "here",
        userSubmittedDomain: domain,
        dataProviderFallback: false,
        discoverAlternativeDomains: false,
        linkedinStandardProfileURL: "",
      },
      {
        headers: {
          authority: "api.trykitt.ai",
          accept: "application/json, text/plain, */*",
          "content-type": "application/json",
          origin: "https://admin.trykitt.ai",
          referer: "https://admin.trykitt.ai/",
          "user-agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "x-truly-session-token": token,
        },
      },
    );

    const kittJobId = response.data.job_id;

    if (!kittJobId) {
      throw new Error("No job ID received");
    }

    return await pollForEmail(kittJobId, fullName, domain, token);
  } catch (error) {
    console.error(`Error finding email for ${fullName}:`, error.message);
    return {
      success: false,
      email: "",
      fullName,
      domain,
      status: "error",
      error: error.message,
    };
  }
}

// Background job processing
async function processJob(jobId) {
  const job = jobs[jobId];
  if (!job) return;

  const results = [];
  const searches = job.searches;

  for (let i = job.processed; i < searches.length; i++) {
    // Check if job was cancelled
    if (jobs[jobId] && jobs[jobId].status === "cancelled") {
      console.log(`Job ${jobId} was cancelled. Stopping processing.`);
      return;
    }

    const search = searches[i];

    // Update progress
    job.processed = i;
    job.currentItem = search;
    job.lastActivity = new Date().toISOString();
    await updateJob(jobId, {
      processed: i,
      currentItem: search,
      lastActivity: new Date().toISOString(),
    });

    // Find email
    const result = await findEmail(search.fullName, search.domain, job.sessionToken);
    results.push({
      ...result,
      serialNo: i + 1,
    });

    // Update job results
    job.results = results;
    await updateJob(jobId, { results });

    // Small delay to avoid rate limiting
    if (i < searches.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  // Generate Excel file with results
  const outputPath = await generateExcelReport(jobId, results);

  // Update job status
  await updateJob(jobId, {
    status: "completed",
    outputFile: outputPath,
    completedAt: new Date().toISOString(),
    processed: searches.length,
  });

  console.log(`Job ${jobId} completed successfully`);
}

// Generate Excel report
async function generateExcelReport(jobId, results) {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet("Email Results");

  worksheet.columns = [
    { header: "S.No", key: "serialNo", width: 10 },
    { header: "Full Name", key: "fullName", width: 30 },
    { header: "Website", key: "domain", width: 30 },
    { header: "Email Found", key: "email", width: 40 },
    { header: "Status", key: "status", width: 15 },
    { header: "Error Message", key: "error", width: 40 },
  ];

  // Style header
  worksheet.getRow(1).font = { bold: true };
  worksheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFE0E0E0" },
  };

  // Add data
  results.forEach((result) => {
    worksheet.addRow({
      serialNo: result.serialNo,
      fullName: result.fullName,
      domain: result.domain,
      email: result.email || "Not found",
      status: result.status,
      error: result.error || "",
    });
  });

  // Highlight found emails
  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) {
      const emailCell = row.getCell(4);
      if (emailCell.value && emailCell.value !== "Not found") {
        emailCell.font = { color: { argb: "FF008000" }, bold: true };
      }
    }
  });

  const outputPath = path.join(__dirname, "results", `results-${jobId}.xlsx`);
  await workbook.xlsx.writeFile(outputPath);

  return outputPath;
}

// API Routes

// Upload endpoint
app.post("/api/upload", upload.single("file"), async (req, res) => {
  try {
    const sessionToken = req.body.sessionToken;
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }

    const jobId = uuidv4();
    const filePath = req.file.path;

    // Read Excel file
    const workbook = XLSX.readFile(filePath);
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    const data = XLSX.utils.sheet_to_json(worksheet);

    if (data.length === 0) {
      return res.status(400).json({ error: "Excel file is empty" });
    }

    const firstRow = data[0];
    const columns = Object.keys(firstRow);

    const fullNameCol = columns.find(
      (col) =>
        col.toLowerCase().includes("fullname") ||
        col.toLowerCase().includes("full name") ||
        col.toLowerCase().includes("name"),
    );

    const websiteCol = columns.find(
      (col) =>
        col.toLowerCase().includes("website") ||
        col.toLowerCase().includes("domain") ||
        col.toLowerCase().includes("web"),
    );

    if (!fullNameCol || !websiteCol) {
      return res.status(400).json({
        error: "Excel must contain Full Name and Website columns",
        foundColumns: columns,
      });
    }

    const searches = data
      .map((row) => ({
        fullName: row[fullNameCol]?.toString().trim(),
        domain: row[websiteCol]
          ?.toString()
          .trim()
          .replace(/^https?:\/\//, "")
          .replace(/^www\./, "")
          .split("/")[0],
      }))
      .filter((item) => item.fullName && item.domain);

    // Create job with persistence
    jobs[jobId] = {
      id: jobId,
      status: "pending",
      total: searches.length,
      processed: 0,
      results: [],
      searches: searches,
      sessionToken: sessionToken,
      fileName: req.file.originalname,
      createdAt: new Date().toISOString(),
      lastActivity: new Date().toISOString(),
      originalFile: req.file.filename,
    };

    await saveJobs(jobs);

    // Start processing asynchronously
    setImmediate(() => {
      processJob(jobId).catch(async (error) => {
        console.error(`Job ${jobId} failed:`, error);
        await updateJob(jobId, {
          status: "failed",
          error: error.message,
        });
      });
    });

    res.json({
      jobId,
      message: "File uploaded successfully. Processing started.",
      totalRecords: searches.length,
    });
  } catch (error) {
    console.error("Upload error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Get job status
app.get("/api/job/:jobId", async (req, res) => {
  const job = jobs[req.params.jobId];

  if (!job) {
    return res.status(404).json({ error: "Job not found" });
  }

  res.json({
    id: job.id,
    status: job.status,
    total: job.total,
    processed: job.processed,
    currentItem: job.currentItem,
    results: job.status === "completed" ? job.results : undefined,
    progress: job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
  });
});

// Download results
app.get("/api/download/:jobId", async (req, res) => {
  const job = jobs[req.params.jobId];

  if (!job || !job.outputFile) {
    return res.status(404).json({ error: "Results not found" });
  }

  // Check if file exists
  try {
    await fs.access(job.outputFile);
    res.download(
      job.outputFile,
      `email-results-${new Date().toISOString().split("T")[0]}.xlsx`,
    );
  } catch (error) {
    res.status(404).json({ error: "Results file not found" });
  }
});

// Get all jobs (for admin)
app.get("/api/jobs", async (req, res) => {
  const jobList = Object.values(jobs).map((job) => ({
    id: job.id,
    status: job.status,
    total: job.total,
    processed: job.processed,
    fileName: job.fileName,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
    progress: job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0,
  }));

  res.json(jobList);
});

// Cancel job
app.post("/api/job/:jobId/cancel", async (req, res) => {
  const job = jobs[req.params.jobId];

  if (!job) {
    return res.status(404).json({ error: "Job not found" });
  }

  if (job.status === "processing" || job.status === "pending") {
    await updateJob(req.params.jobId, {
      status: "cancelled",
      completedAt: new Date().toISOString(),
    });
    res.json({ message: "Job cancelled successfully" });
  } else {
    res.status(400).json({ error: "Job cannot be cancelled" });
  }
});

// Clean up old jobs (runs daily at 2 AM)
cron.schedule("0 2 * * *", async () => {
  console.log("Running cleanup of old jobs...");
  const oneWeekAgo = new Date();
  oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

  for (const [jobId, job] of Object.entries(jobs)) {
    const jobDate = new Date(job.createdAt);
    if (jobDate < oneWeekAgo && job.status === "completed") {
      // Delete result file
      if (job.outputFile) {
        try {
          await fs.unlink(job.outputFile);
        } catch (error) {
          console.error(`Error deleting file for job ${jobId}:`, error);
        }
      }
      // Delete original upload
      if (job.originalFile) {
        try {
          await fs.unlink(path.join(__dirname, "uploads", job.originalFile));
        } catch (error) {
          console.error(`Error deleting upload for job ${jobId}:`, error);
        }
      }
      // Remove from jobs
      delete jobs[jobId];
    }
  }

  await saveJobs(jobs);
  console.log("Cleanup completed");
});

// Graceful shutdown
process.on("SIGTERM", async () => {
  console.log("SIGTERM received. Saving jobs before shutdown...");
  await saveJobs(jobs);
  process.exit(0);
});

process.on("SIGINT", async () => {
  console.log("SIGINT received. Saving jobs before shutdown...");
  await saveJobs(jobs);
  process.exit(0);
});

// Start server
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Jobs persistence file: ${JOBS_FILE}`);
});
