"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
function revision(entry) { return String(entry.updatedAt || entry.createdAt || entry.serverReceivedAt || ""); }
function newestEntries(entries) {
  const byId = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || !entry.id) continue;
    const old = byId.get(entry.id);
    if (!old || revision(entry) >= revision(old)) byId.set(entry.id, entry);
  }
  return [...byId.values()].sort((a,b) => revision(b).localeCompare(revision(a)));
}
function createValidationLogStore(file) {
  let tail = Promise.resolve();
  async function readAll() {
    try {
      const contents = await fs.readFile(file, "utf8");
      return contents.split(/\r?\n/).filter(Boolean).map(line => {
        try { return JSON.parse(line); } catch { return null; }
      }).filter(Boolean);
    } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  }
  function append(entry) {
    const task = tail.then(async () => {
      const current = newestEntries(await readAll()).find(item => item.id === entry.id);
      if (current && revision(current) >= revision(entry)) return current;
      await fs.mkdir(path.dirname(file), { recursive: true });
      const { syncPending, ...data } = entry;
      const saved = { ...data, serverReceivedAt: new Date().toISOString(), schemaVersion: "validation-log-v2" };
      await fs.appendFile(file, JSON.stringify(saved) + "\n", "utf8");
      return saved;
    });
    tail = task.catch(() => {});
    return task;
  }
  async function recent(limit = 100) {
    await tail;
    return newestEntries(await readAll()).slice(0, Math.max(1, Math.min(500, Number(limit) || 100)));
  }
  return { append, recent };
}
module.exports = { createValidationLogStore, newestEntries };
