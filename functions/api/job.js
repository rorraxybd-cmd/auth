// Cloudflare Pages Function: /api/job
// Handles validation, quiz scoring, duplicate protection, admin CRUD, and D1 persistence.

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const EXPECTED_QUIZ_ANSWERS = {
  q_1: "Knock softly & check timing",
  q_2: "Greet calmly & wait for seat",
  q_3: "State name & purpose clearly",
  q_4: "Steady & polite",
  q_5: "Open & attentive",
  q_6: "Silent / off beforehand",
  q_7: "Link to outcomes & time saved",
  q_8: "Listen fully before answering",
  q_9: "Acknowledge & stay calm",
  q_10: "Natural & respectful",
  q_11: "Offer neatly when invited",
  q_12: "Highlight privacy & control",
  q_13: "Respect their schedule",
  q_14: "Summarize next step clearly",
  q_15: "Confirm date & channel",
  q_16: "Thank them warmly",
  q_17: "Stand, nod & close softly",
  q_18: "Keep composed & quiet",
  q_19: "Log accurate summary",
  q_20: "Dignified ambassador",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function sanitizeUrl(url) {
  const trimmed = String(url || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return "";
  } catch {
    return "";
  }
}

function calculateQuizScore(pitchQuiz) {
  if (!pitchQuiz || typeof pitchQuiz !== "object") {
    return { answered: 0, total: 20, score: 0 };
  }
  const keys = Object.keys(EXPECTED_QUIZ_ANSWERS);
  let answered = 0;
  let score = 0;
  for (const key of keys) {
    const val = String(pitchQuiz[key] || "").trim();
    if (val) {
      answered += 1;
      if (val === EXPECTED_QUIZ_ANSWERS[key]) {
        score += 1;
      }
    }
  }
  return { answered, total: keys.length, score };
}

function isAdminAuthorized(request, env) {
  const expected = String(env.JOB_ADMIN_TOKEN || env.ADMIN_TOKEN || "").trim();
  if (!expected) return true;
  const auth = request.headers.get("Authorization") || "";
  return auth === `Bearer ${expected}`;
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const db = env.retail || env.DB || env.D1 || env.db || env.chat;
  if (!db) {
    return jsonResponse({ success: false, error: "D1 database binding (retail / DB) not configured." }, 500);
  }

  if (request.method === "GET") {
    try {
      const url = new URL(request.url);
      if (url.searchParams.get("list") === "1") {
        if (!isAdminAuthorized(request, env)) {
          return jsonResponse({ success: false, error: "Unauthorized admin token." }, 401);
        }
        const rows = await db
          .prepare(
            `SELECT id, application_ref, position, work_mode, age, full_name, guardian_name,
                    date_of_birth, nid_number, whatsapp, email, village, post_office, thana,
                    district, division, experience, quiz_score, pitch_quiz_json,
                    nid_doc_url, certificate_doc_url, country, status, created_at
             FROM job_applications ORDER BY datetime(created_at) DESC, id DESC LIMIT 300`
          )
          .all();
        return jsonResponse({ success: true, applications: rows.results || [] });
      }

      const ref = (url.searchParams.get("ref") || "").trim();
      if (!ref) {
        return jsonResponse({ success: false, error: "Application reference (?ref=) is required." }, 400);
      }

      const row = await db
        .prepare(
          `SELECT application_ref, position, work_mode, full_name, status, quiz_score, created_at
           FROM job_applications WHERE application_ref = ? LIMIT 1`
        )
        .bind(ref)
        .first();

      if (!row) {
        return jsonResponse({ success: false, error: "Application not found." }, 404);
      }
      return jsonResponse({ success: true, application: row });
    } catch (err) {
      return jsonResponse({ success: false, error: err.message || "Query error" }, 500);
    }
  }

  if (request.method === "PATCH") {
    if (!isAdminAuthorized(request, env)) {
      return jsonResponse({ success: false, error: "Unauthorized admin token." }, 401);
    }
    try {
      const body = await request.json().catch(() => ({}));
      const ref = String(body.applicationRef || "").trim();
      const status = String(body.status || "").trim().toLowerCase();
      const allowed = ["pending", "shortlisted", "interview", "hired", "rejected"];
      if (!ref || !allowed.includes(status)) {
        return jsonResponse({ success: false, error: "Invalid applicationRef or status." }, 400);
      }
      await db
        .prepare(
          `UPDATE job_applications SET status = ?, updated_at = datetime('now') WHERE application_ref = ?`
        )
        .bind(status, ref)
        .run();
      return jsonResponse({ success: true, applicationRef: ref, status });
    } catch (err) {
      return jsonResponse({ success: false, error: err.message || "Update error" }, 500);
    }
  }

  if (request.method === "DELETE") {
    if (!isAdminAuthorized(request, env)) {
      return jsonResponse({ success: false, error: "Unauthorized admin token." }, 401);
    }
    try {
      const url = new URL(request.url);
      const ref = (url.searchParams.get("ref") || "").trim();
      if (!ref) {
        return jsonResponse({ success: false, error: "Reference (?ref=) is required." }, 400);
      }
      await db.prepare(`DELETE FROM job_applications WHERE application_ref = ?`).bind(ref).run();
      return jsonResponse({ success: true, deletedRef: ref });
    } catch (err) {
      return jsonResponse({ success: false, error: err.message || "Delete error" }, 500);
    }
  }

  if (request.method !== "POST") {
    return jsonResponse({ success: false, error: "Method not allowed" }, 405);
  }

  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ success: false, error: "Invalid JSON payload." }, 400);
    }

    const position = String(body.position || "").trim();
    const workMode = String(body.workMode || "Part-Time").trim();
    const age = Number(body.age || 0);
    const fullName = String(body.fullName || "").trim();
    const guardianName = String(body.guardianName || "").trim();
    const dateOfBirth = String(body.dateOfBirth || "").trim();
    const nidNumber = String(body.nidNumber || "").trim();
    const gender = String(body.gender || "Unspecified").trim();
    const whatsapp = String(body.whatsapp || "").trim();
    const email = String(body.email || "").trim().toLowerCase();

    const village = String(body.village || "").trim();
    const postOffice = String(body.postOffice || "").trim();
    const thana = String(body.thana || "").trim();
    const district = String(body.district || "").trim();
    const division = String(body.division || "").trim();
    const experience = String(body.experience || "None").trim();

    const nidDocUrl = sanitizeUrl(body.nidDocUrl);
    const certificateDocUrl = sanitizeUrl(body.certificateDocUrl);

    if (!position || !fullName || !guardianName || !dateOfBirth || !nidNumber || !whatsapp || !email) {
      return jsonResponse({ success: false, error: "Please fill in all required identity and role fields." }, 400);
    }
    if (!Number.isFinite(age) || age < 18 || age > 75) {
      return jsonResponse({ success: false, error: "Applicant age must be between 18 and 75." }, 400);
    }
    if (!isValidEmail(email)) {
      return jsonResponse({ success: false, error: "Please provide a valid email address." }, 400);
    }
    if (!village || !postOffice || !thana || !district || !division) {
      return jsonResponse({ success: false, error: "Please complete all address fields." }, 400);
    }
    if (!nidDocUrl) {
      return jsonResponse({ success: false, error: "Valid NID / Birth Reg. / Citizenship document URL is required." }, 400);
    }

    const pitchQuiz = body.pitchQuiz && typeof body.pitchQuiz === "object" ? body.pitchQuiz : {};
    const quizStats = calculateQuizScore(pitchQuiz);
    if (quizStats.answered < quizStats.total) {
      return jsonResponse(
        { success: false, error: `Please answer all ${quizStats.total} quiz questions (${quizStats.answered} answered).` },
        400
      );
    }

    const existing = await db
      .prepare(
        `SELECT application_ref, status FROM job_applications
         WHERE nid_number = ? AND position = ? LIMIT 1`
      )
      .bind(nidNumber, position)
      .first();

    if (existing) {
      return jsonResponse(
        {
          success: false,
          error: `An application already exists for this NID & role (Ref: ${existing.application_ref}).`,
        },
        409
      );
    }

    const cf = request.cf || {};
    const country = String(body.country || cf.country || "Bangladesh").trim();
    const ipAddress = String(
      request.headers.get("CF-Connecting-IP") || body.ipAddress || ""
    ).trim();

    const randomPart = Math.floor(1000 + Math.random() * 9000);
    const applicationRef = String(
      body.applicationRef || `RX-JOB-${Date.now().toString().slice(-6)}-${randomPart}`
    );

    await db
      .prepare(
        `INSERT INTO job_applications (
          application_ref, position, work_mode, age, full_name, guardian_name,
          date_of_birth, nid_number, gender, whatsapp, email,
          village, post_office, thana, district, division,
          experience, pitch_quiz_json, quiz_score, nid_doc_url, certificate_doc_url,
          country, ip_address, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
      )
      .bind(
        applicationRef,
        position,
        workMode,
        Math.trunc(age),
        fullName,
        guardianName,
        dateOfBirth,
        nidNumber,
        gender,
        whatsapp,
        email,
        village,
        postOffice,
        thana,
        district,
        division,
        experience,
        JSON.stringify(pitchQuiz),
        quizStats.score,
        nidDocUrl,
        certificateDocUrl,
        country,
        ipAddress
      )
      .run();

    return jsonResponse(
      {
        success: true,
        applicationRef,
        quizScore: quizStats.score,
        quizTotal: quizStats.total,
        message: "Job application saved to Cloudflare D1.",
      },
      201
    );
  } catch (err) {
    const msg = String(err?.message || "Database error");
    if (msg.includes("UNIQUE constraint failed")) {
      return jsonResponse({ success: false, error: "Duplicate application reference. Please retry." }, 409);
    }
    return jsonResponse({ success: false, error: msg }, 500);
  }
}
