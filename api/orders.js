import { getRedis, isAdminRequest } from "./redis.js";

const VALID_STATUSES = ["pending", "processing", "completed", "delivered", "cancelled"];
const VALID_PAYMENT_STATUSES = ["pending", "paid", "failed", "refunded"];

function setCommonHeaders(res) {
  const corsOrigin = process.env.ADMIN_ORIGIN;
  if (corsOrigin) res.setHeader("Access-Control-Allow-Origin", corsOrigin);
  res.setHeader("Access-Control-Allow-Methods", "GET, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin");
}

function time(value) {
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

async function scanKeys(redis, match) {
  const keys = [];
  let cursor = "0";
  do {
    const result = await redis.scan(cursor, { MATCH: match, COUNT: 200 });
    cursor = String(result.cursor || "0");
    keys.push(...result.keys);
  } while (cursor !== "0");
  return keys;
}

async function removeFromCustomerIndex(redis, order) {
  if (!order || !order.email) return;
  try {
    const key = `customer:${order.email}:orders`;
    const raw = await redis.get(key);
    if (!raw) return;
    let ids;
    try { ids = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(ids)) return;
    const filtered = ids.filter((id) => id !== order.orderId);
    await redis.set(key, JSON.stringify(filtered));
  } catch (error) {
    console.error("[orders] Could not update customer index:", error);
  }
}

export default async function handler(req, res) {
  setCommonHeaders(res);
  if (req.method === "OPTIONS") return res.status(200).end();

  // Auth check — constant-time comparison, fails closed without ADMIN_KEY
  if (!isAdminRequest(req)) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  let redis;
  try {
    redis = await getRedis();
  } catch (error) {
    console.error("[orders] Store unavailable:", error);
    return res.status(503).json({ success: false, error: "Order store is unavailable" });
  }

  /* =========================
     GET — list orders
  ==========================*/
  if (req.method === "GET") {
    try {
      const query = req.query || {};
      const pageNum = Math.max(1, parseInt(query.page, 10) || 1);
      const limitNum = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 50));
      const status = query.status ? String(query.status) : "";
      const search = query.search ? String(query.search).toLowerCase().trim() : "";
      const summaryOnly = String(query.summary) === "1" || String(query.summary) === "true";

      const allKeys = await scanKeys(redis, "order:*");

      if (allKeys.length === 0) {
        if (summaryOnly) {
          return res.status(200).json({
            success: true,
            summary: { pending: 0, total: 0, newestOrderId: null, newestCreatedAt: null, newestOrder: null },
          });
        }
        return res.status(200).json({
          success: true,
          orders: [],
          total: 0,
          page: pageNum,
          pages: 0,
          stats: { revenue: 0, pendingRevenue: 0, pending: 0, completed: 0, cancelled: 0, today: 0, total: 0 },
        });
      }

      // MGET — single round-trip instead of N individual GETs
      const raw = await redis.mGet(allKeys);
      let orders = raw
        .filter(Boolean)
        .map((item) => {
          try { return JSON.parse(item); } catch (error) {
            console.error("Failed to parse order:", error);
            return null;
          }
        })
        .filter((order) => order && order.orderId)
        .sort((a, b) => time(b.createdAt) - time(a.createdAt));

      // Cheap poll payload for the admin new-order watcher: one scan + MGET,
      // no pagination and no per-order round trips.
      if (summaryOnly) {
        const newest = orders[0] || null;
        return res.status(200).json({
          success: true,
          summary: {
            pending: orders.filter((o) => o.status === "pending").length,
            total: orders.length,
            newestOrderId: newest ? newest.orderId : null,
            newestCreatedAt: newest ? newest.createdAt : null,
            newestOrder: newest
              ? { orderId: newest.orderId, fullname: newest.fullname || "", total: newest.total || 0 }
              : null,
          },
        });
      }

      // Stats are computed from the full dataset, before list filters.
      const today = new Date().toDateString();
      const stats = {
        total: orders.length,
        // Revenue counts only paid orders; cancelled orders never count.
        revenue: Math.round(
          orders
            .filter((o) => o.status !== "cancelled" && o.paymentStatus === "paid")
            .reduce((sum, o) => sum + (Number(o.total) || 0), 0) * 100
        ) / 100,
        // Everything not yet paid that would still count as revenue.
        pendingRevenue: Math.round(
          orders
            .filter((o) => o.status !== "cancelled" && o.paymentStatus !== "paid")
            .reduce((sum, o) => sum + (Number(o.total) || 0), 0) * 100
        ) / 100,
        pending: orders.filter((o) => o.status === "pending").length,
        completed: orders.filter((o) => o.status === "completed" || o.status === "delivered").length,
        cancelled: orders.filter((o) => o.status === "cancelled").length,
        today: orders.filter((o) => new Date(o.createdAt).toDateString() === today).length,
      };

      if (status && status !== "all") {
        orders = orders.filter((o) => o.status === status);
      }
      if (search) {
        orders = orders.filter(
          (o) =>
            String(o.orderId || "").toLowerCase().includes(search) ||
            String(o.email || "").toLowerCase().includes(search) ||
            String(o.fullname || "").toLowerCase().includes(search)
        );
      }

      const total = orders.length;
      const pages = Math.ceil(total / limitNum);
      const start = (pageNum - 1) * limitNum;
      const pageOrders = orders.slice(start, start + limitNum);

      return res.status(200).json({
        success: true,
        orders: pageOrders,
        total,
        page: pageNum,
        pages,
        stats,
      });
    } catch (error) {
      console.error("Orders fetch error:", error);
      return res.status(500).json({ success: false, error: "Failed to load orders" });
    }
  }

  /* =========================
     PATCH — update order status
  ==========================*/
  if (req.method === "PATCH") {
    try {
      const body = req.body || {};
      const orderId = String(body.orderId ?? "").trim();
      const status = body.status !== undefined ? String(body.status).trim() : "";
      const paymentStatus = body.paymentStatus !== undefined ? String(body.paymentStatus).trim() : "";

      if (!orderId || (!status && !paymentStatus)) {
        return res.status(400).json({ success: false, error: "orderId and a status or paymentStatus are required" });
      }
      if (status && !VALID_STATUSES.includes(status)) {
        return res.status(400).json({
          success: false,
          error: `Invalid status. Must be one of: ${VALID_STATUSES.join(", ")}`,
        });
      }
      if (paymentStatus && !VALID_PAYMENT_STATUSES.includes(paymentStatus)) {
        return res.status(400).json({
          success: false,
          error: `Invalid paymentStatus. Must be one of: ${VALID_PAYMENT_STATUSES.join(", ")}`,
        });
      }

      const raw = await redis.get(`order:${orderId}`);
      if (!raw) return res.status(404).json({ success: false, error: "Order not found" });

      let order;
      try { order = JSON.parse(raw); } catch {
        return res.status(500).json({ success: false, error: "Stored order is corrupted" });
      }

      if (status) order.status = status;
      if (paymentStatus) order.paymentStatus = paymentStatus;
      order.updatedAt = new Date().toISOString();
      await redis.set(`order:${orderId}`, JSON.stringify(order));

      console.log(`[orders/PATCH] Order ${orderId} status="${order.status}" paymentStatus="${order.paymentStatus}"`);
      return res.status(200).json({ success: true, order });
    } catch (error) {
      console.error("Order update error:", error);
      return res.status(500).json({ success: false, error: "Failed to update order" });
    }
  }

  /* =========================
     DELETE — remove an order
  ==========================*/
  if (req.method === "DELETE") {
    try {
      const body = req.body || {};
      const orderId = String(body.orderId ?? "").trim();
      if (!orderId) return res.status(400).json({ success: false, error: "orderId is required" });

      const raw = await redis.get(`order:${orderId}`);
      if (!raw) return res.status(404).json({ success: false, error: "Order not found" });

      let order = null;
      try { order = JSON.parse(raw); } catch { /* still delete */ }

      const deleted = await redis.del(`order:${orderId}`);
      if (!deleted) return res.status(500).json({ success: false, error: "Failed to delete order" });

      await removeFromCustomerIndex(redis, order);

      console.log(`[orders/DELETE] Order ${orderId} deleted`);
      return res.status(200).json({ success: true });
    } catch (error) {
      console.error("Order delete error:", error);
      return res.status(500).json({ success: false, error: "Failed to delete order" });
    }
  }

  return res.status(405).json({ success: false, error: "Method not allowed" });
}
