/**
 * RORRAXY COURIER ADMIN OVERVIEW & SETTLEMENT API
 * Endpoint: /api/courier/admin
 *
 * Provides aggregated metrics, daily settlement breakdown, and staff/merchant
 * summaries exclusively for authenticated Admin sessions.
 */

import { authenticateSession } from "./auth.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Session-Token",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function getDB(env) {
  return env.retail || env.DB || null;
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const db = getDB(env);
  if (!db) {
    return jsonResponse({ success: false, error: "D1 database binding missing." }, 500);
  }

  const session = await authenticateSession(request, db);
  if (!session || session.role !== "admin") {
    return jsonResponse({ success: false, error: "Admin access required." }, 403);
  }

  try {
    let totals = null;
    try {
      totals = await db
        .prepare(
          `SELECT
             COUNT(*) AS total_shipments,
             SUM(CASE WHEN current_status = 'delivered' THEN 1 ELSE 0 END) AS delivered_count,
             SUM(CASE WHEN current_status IN ('return_initiated', 'return_with_manager', 'returned_to_seller') THEN 1 ELSE 0 END) AS return_count,
             SUM(CASE WHEN current_status = 'delivered' THEN COALESCE(cod_amount, 0) ELSE 0 END) AS total_cod_delivered,
             SUM(CASE WHEN current_status = 'delivered' THEN COALESCE(locked_commission_amount, 0) ELSE 0 END) AS total_locked_commission
           FROM courier_shipments`
        )
        .first();
    } catch (_err) {
      totals = await db
        .prepare(
          `SELECT
             COUNT(*) AS total_shipments,
             SUM(CASE WHEN current_status = 'delivered' THEN 1 ELSE 0 END) AS delivered_count,
             SUM(CASE WHEN current_status IN ('return_initiated', 'return_with_manager', 'returned_to_seller') THEN 1 ELSE 0 END) AS return_count,
             SUM(CASE WHEN current_status = 'delivered' THEN COALESCE(cod_amount, 0) ELSE 0 END) AS total_cod_delivered,
             0 AS total_locked_commission
           FROM courier_shipments`
        )
        .first();
    }

    let riderBreakdown = { results: [] };
    try {
      riderBreakdown = await db
        .prepare(
          `SELECT
             s.delivered_by_rider_id AS rider_id,
             COALESCE(st.full_name, s.delivered_by_rider_id) AS rider_name,
             COUNT(*) AS delivered_parcels,
             SUM(COALESCE(s.cod_amount, 0)) AS cod_collected,
             SUM(COALESCE(s.locked_commission_amount, 0)) AS locked_commission
           FROM courier_shipments s
           LEFT JOIN courier_staff st ON st.staff_id = s.delivered_by_rider_id
           WHERE s.current_status = 'delivered' AND s.delivered_by_rider_id IS NOT NULL
           GROUP BY s.delivered_by_rider_id, st.full_name
           ORDER BY locked_commission DESC`
        )
        .all();
    } catch (_riderErr) {
      riderBreakdown = { results: [] };
    }

    return jsonResponse({
      success: true,
      summary: {
        total_shipments: Number(totals?.total_shipments || 0),
        delivered_count: Number(totals?.delivered_count || 0),
        return_count: Number(totals?.return_count || 0),
        total_cod_delivered: Number(totals?.total_cod_delivered || 0),
        total_locked_commission: Number(totals?.total_locked_commission || 0),
      },
      rider_settlements: riderBreakdown.results || [],
    });
  } catch (err) {
    return jsonResponse({ success: false, error: err?.message || "Admin overview error." }, 500);
  }
}
