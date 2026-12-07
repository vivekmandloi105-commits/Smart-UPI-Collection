const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, "data");
const DB_PATH = path.join(DATA_DIR, "app.db");
const adminSessions = new Map();
const DEFAULT_ADMIN = { username: "admin", password: "admin123" };

function makeId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function getSplitParts(amount) {
  const maxPerPart = 2000;
  const parts = [];
  let remaining = Number(amount);
  let partNumber = 1;

  while (remaining > 0) {
    const value = Math.min(maxPerPart, remaining);
    parts.push({ part: partNumber, amount: Number(value.toFixed(2)) });
    remaining = Number((remaining - value).toFixed(2));
    partNumber += 1;
  }

  return parts;
}

function normalizeProfile(profile) {
  return {
    id: profile.id || makeId("profile"),
    name: String(profile.name || "").trim(),
    merchant: String(profile.merchant || "").trim(),
    upi: String(profile.upi || "").trim(),
    accountNumber: String(profile.accountNumber || "").trim(),
    ifsc: String(profile.ifsc || "").trim(),
    createdAt: profile.createdAt || new Date().toISOString()
  };
}

function normalizeHistoryEntry(entry) {
  const amount = Number(entry.amount || 0);
  return {
    id: entry.id || makeId("txn"),
    ref: entry.ref || makeId("TXN"),
    date: entry.date || new Date().toLocaleString("en-IN"),
    customer: String(entry.customer || "").trim(),
    merchant: String(entry.merchant || "").trim(),
    amount,
    status: String(entry.status || "PENDING").toUpperCase(),
    method: String(entry.method || "UPI"),
    note: String(entry.note || ""),
    utr: String(entry.utr || "N/A")
  };
}

const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error("Database open error:", err.message);
    return;
  }

  const initSql = `
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      name TEXT,
      merchant TEXT,
      upi TEXT,
      accountNumber TEXT,
      ifsc TEXT,
      createdAt TEXT
    );

    CREATE TABLE IF NOT EXISTS history (
      id TEXT PRIMARY KEY,
      ref TEXT UNIQUE,
      date TEXT,
      customer TEXT,
      merchant TEXT,
      amount REAL,
      status TEXT,
      method TEXT,
      note TEXT,
      utr TEXT
    );
  `;

  db.exec(initSql, (execErr) => {
    if (execErr) {
      console.error("DB init error:", execErr.message);
    } else {
      console.log("SQLite database initialized at", DB_PATH);
    }
  });
});

function createToken() {
  return `admin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function requireAdmin(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : authHeader;

  if (!token || !adminSessions.has(token)) {
    return res.status(401).json({ error: "Unauthorized. Please log in as admin." });
  }

  req.admin = adminSessions.get(token);
  next();
}

function getDb(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function allDb(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

function runDb(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ id: this.lastID, changes: this.changes });
    });
  });
}

app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", app: "Smart UPI Collection Backend", time: new Date().toISOString() });
});

app.post("/api/admin/login", (req, res) => {
  const { username, password } = req.body || {};

  if (username === DEFAULT_ADMIN.username && password === DEFAULT_ADMIN.password) {
    const token = createToken();
    adminSessions.set(token, { username, loggedInAt: new Date().toISOString() });
    return res.json({ success: true, token, username });
  }

  return res.status(401).json({ error: "Invalid username or password." });
});

app.get("/api/admin/me", requireAdmin, (req, res) => {
  res.json({ username: req.admin.username, loggedInAt: req.admin.loggedInAt });
});

app.get("/api/admin/dashboard", requireAdmin, async (req, res) => {
  try {
    const profiles = await allDb("SELECT * FROM profiles ORDER BY createdAt DESC");
    const rawHistory = await allDb("SELECT * FROM history ORDER BY date DESC");
    const history = rawHistory.filter((item) => String(item.method || "").toUpperCase() !== "INTERNAL RECEIVE");
    const receivedStatuses = ["PAID", "BANK_TRANSFER"];
    const paidAmount = history.filter((item) => receivedStatuses.includes(item.status)).reduce((sum, item) => sum + Number(item.amount || 0), 0);

    const profileSummary = profiles.map((profile) => {
      const profileHistory = history.filter((item) => {
        const profileName = String(profile.merchant || "").trim().toLowerCase();
        const itemName = String(item.merchant || "").trim().toLowerCase();
        return profileName && (itemName === profileName || itemName.includes(profileName));
      });

      const totalReceived = profileHistory.filter((item) => receivedStatuses.includes(item.status)).reduce((sum, item) => sum + Number(item.amount || 0), 0);

      return {
        profileId: profile.id,
        profileName: profile.name,
        merchantName: profile.merchant,
        totalReceived,
        paid: profileHistory.filter((item) => item.status === "PAID").length,
        bankTransfer: profileHistory.filter((item) => item.status === "BANK_TRANSFER").length,
        pending: profileHistory.filter((item) => item.status === "PENDING").length,
        failed: profileHistory.filter((item) => item.status === "FAILED").length,
        totalRecords: profileHistory.length
      };
    });

    res.json({
      admin: req.admin.username,
      stats: {
        totalProfiles: profiles.length,
        totalRecords: history.length,
        paidAmount,
        pending: history.filter((item) => item.status === "PENDING").length,
        failed: history.filter((item) => item.status === "FAILED").length,
        bankTransfer: history.filter((item) => item.status === "BANK_TRANSFER").length
      },
      profiles,
      history,
      profileSummary
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/profiles", async (req, res) => {
  try {
    const rows = await allDb("SELECT * FROM profiles ORDER BY createdAt DESC");
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/profiles", async (req, res) => {
  const body = req.body || {};
  const profile = normalizeProfile(body);

  if (!profile.name || !profile.merchant || !profile.upi) {
    return res.status(400).json({ error: "Profile name, merchant and UPI ID are required." });
  }

  try {
    const existing = await getDb("SELECT id FROM profiles WHERE LOWER(name) = LOWER(?)", [profile.name]);

    if (existing) {
      await runDb(
        `UPDATE profiles SET name=?, merchant=?, upi=?, accountNumber=?, ifsc=?, createdAt=? WHERE id=?`,
        [profile.name, profile.merchant, profile.upi, profile.accountNumber, profile.ifsc, profile.createdAt, existing.id]
      );
      const updated = await getDb("SELECT * FROM profiles WHERE id = ?", [existing.id]);
      return res.status(200).json(updated);
    }

    await runDb(
      `INSERT INTO profiles (id, name, merchant, upi, accountNumber, ifsc, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [profile.id, profile.name, profile.merchant, profile.upi, profile.accountNumber, profile.ifsc, profile.createdAt]
    );

    const saved = await getDb("SELECT * FROM profiles WHERE id = ?", [profile.id]);
    res.status(201).json(saved);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete("/api/profiles/:id", async (req, res) => {
  try {
    const existing = await getDb("SELECT id FROM profiles WHERE id = ?", [req.params.id]);
    if (!existing) {
      return res.status(404).json({ error: "Profile not found." });
    }

    await runDb("DELETE FROM profiles WHERE id = ?", [req.params.id]);
    res.json({ success: true, deletedId: req.params.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/history", async (req, res) => {
  try {
    const rows = await allDb("SELECT * FROM history ORDER BY date DESC");
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/history", async (req, res) => {
  const payload = normalizeHistoryEntry(req.body || {});

  try {
    await runDb(
      `INSERT INTO history (id, ref, date, customer, merchant, amount, status, method, note, utr) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [payload.id, payload.ref, payload.date, payload.customer, payload.merchant, payload.amount, payload.status, payload.method, payload.note, payload.utr]
    );
    const saved = await getDb("SELECT * FROM history WHERE id = ?", [payload.id]);
    res.status(201).json(saved);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.patch("/api/history/:id", async (req, res) => {
  try {
    const existing = await getDb("SELECT * FROM history WHERE id = ? OR ref = ?", [req.params.id, req.params.id]);
    if (!existing) {
      return res.status(404).json({ error: "History item not found." });
    }

    const updated = normalizeHistoryEntry({ ...existing, ...req.body, id: existing.id, ref: existing.ref, date: existing.date });
    await runDb(
      `UPDATE history SET ref=?, date=?, customer=?, merchant=?, amount=?, status=?, method=?, note=?, utr=? WHERE id=?`,
      [updated.ref, updated.date, updated.customer, updated.merchant, updated.amount, updated.status, updated.method, updated.note, updated.utr, updated.id]
    );

    const row = await getDb("SELECT * FROM history WHERE id = ?", [updated.id]);
    res.json(row);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete("/api/history", async (req, res) => {
  try {
    await runDb("DELETE FROM history");
    res.json({ success: true, deleted: 0 });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/payments/analyze", (req, res) => {
  const { customer, merchant, upi, amount } = req.body || {};
  const amountValue = Number(amount);

  if (!customer || !merchant || !upi) {
    return res.status(400).json({ error: "Customer, merchant and UPI ID are required." });
  }

  if (!Number.isFinite(amountValue) || amountValue <= 0) {
    return res.status(400).json({ error: "Valid amount is required." });
  }

  const route = amountValue >= 10000 ? "BANK_TRANSFER" : "UPI_SPLIT";
  const splitParts = route === "UPI_SPLIT" ? getSplitParts(amountValue) : [];

  res.json({
    customer,
    merchant,
    upi,
    amount: amountValue,
    route,
    splitParts,
    maxSplitAmount: 2000,
    limit: 10000,
    qrText: `upi://pay?pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent(merchant)}&am=${encodeURIComponent(amountValue.toFixed(2))}&cu=INR`
  });
});

app.get("/api/payments/summary", async (req, res) => {
  try {
    const rows = await allDb("SELECT * FROM history");
    const paidAmount = rows.filter((item) => item.status === "PAID").reduce((sum, item) => sum + Number(item.amount || 0), 0);

    res.json({
      totalRecords: rows.length,
      paidAmount,
      pending: rows.filter((item) => item.status === "PENDING").length,
      failed: rows.filter((item) => item.status === "FAILED").length
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.use(express.static(__dirname));

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) {
    return next();
  }
  res.sendFile(path.join(__dirname, "index.html"));
});

app.listen(PORT, () => {
  console.log(`Smart UPI Collection backend running on http://localhost:${PORT}`);
});
