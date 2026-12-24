# CWap — Jobs Management Implementation Plan

## 1. Goal
Implement a registration-free job management system where users can submit, view, look up, and remove their own jobs without creating an account. Users must never see jobs submitted by other users.

---

## 2. Anonymous Session & Access Model

### 2.1 Session Cookie (`cwap_session`)
- **Creation:** On the user's first job submission (or first request to the jobs API), generate a cryptographically secure random session token (≥ 128 bits of entropy) on the server.
- **Cookie Attributes:**
  - `HttpOnly`
  - `Secure` (in production HTTPS)
  - `SameSite=Lax`
  - `Max-Age`: 30 days (configurable)
- **Storage:** Store only the SHA-256 hash of `cwap_session` (`session_token_hash`) in the database.
- **Consent:** Treat `cwap_session` as a strictly necessary cookie (no consent wall required; show a brief informational notice on the Jobs UI).

### 2.2 Isolation & Recovery
- **List Isolation:** `GET /api/jobs` returns only jobs whose `session_token_hash` matches the caller's `cwap_session` cookie.
- **Cookie-Cleared / Cookie-Blocked Fallback:** Users can retrieve any specific job by entering their existing `job_id` into the lookup input or visiting `/jobs/{job_id}`, even if cookies are cleared or disabled.

---

## 3. Database Schema (`jobs`)

| Column | Type | Notes |
| :--- | :--- | :--- |
| `job_id` | `TEXT (PK)` | Provided by the existing Job ID generator |
| `session_token_hash` | `TEXT (INDEX)` | SHA-256 hash of `cwap_session` |
| `name` | `TEXT` | User-supplied job name |
| `status` | `TEXT` | `queued` \| `running` \| `completed` \| `failed` |
| `input_payload` | `JSON` | Job parameters / input file references |
| `result_payload` | `JSON / TEXT` | Output summary or result file path |
| `created_at` | `TIMESTAMP` | UTC creation time |
| `updated_at` | `TIMESTAMP` | UTC last update time |
| `expires_at` | `TIMESTAMP` | Retention cutoff for automatic cleanup |

---

## 4. API Endpoints

### `POST /api/jobs` — Submit a Job
- Read `cwap_session` cookie; if absent, generate a new token and attach `Set-Cookie` to the response.
- Persist the new job using the existing `job_id` generator and `SHA256(cwap_session)`.
- Enqueue the job for execution.
- Return `201 Created` with `job_id`, `name`, `status`, `created_at`, and direct lookup URL (`/jobs/{job_id}`).

### `GET /api/jobs` — List Current User's Jobs
- Read `cwap_session` cookie. If missing, return `200 OK` with `[]`.
- Query all non-expired jobs matching `SHA256(cwap_session)`, sorted by `created_at DESC`.

### `GET /api/jobs/{job_id}` — Look Up a Single Job
- Fetch the job by exact `job_id` (does not require `cwap_session` cookie).
- Return `200 OK` with job details/results, or `404 Not Found`.

### `DELETE /api/jobs/{job_id}` — Remove / Cancel a Job
- Require a valid `cwap_session` cookie whose hash matches `job.session_token_hash`.
- If mismatched or missing, return `403 Forbidden`.
- Cancel (if running/queued) and delete or mark removed; return `204 No Content`.

---

## 5. Jobs UI Components

1. **Session Notice:** Short banner explaining that jobs are tracked via a strictly necessary cookie and advising users to save their `job_id` in case cookies are cleared.
2. **Submission Form:** Submits to `POST /api/jobs`. On success, displays the returned `job_id` with a copy button and prepends the job to the user's list.
3. **Job ID Lookup Bar:** Input + button calling `GET /api/jobs/{job_id}` to display status/results for a specific job without relying on cookies.
4. **My Jobs Table:** Populated from `GET /api/jobs`. Columns: `Job ID` (with copy button), `Name`, `Status`, `Submitted At`, and `Actions` (View / Delete).
5. **Cookie-Disabled Warning:** If `POST /api/jobs` succeeds but subsequent `GET /api/jobs` returns empty (cookies blocked by browser), display a prominent warning telling the user to bookmark or copy their `job_id`.

---

## 6. Operational & Security Requirements
- **Ownership Enforcement:** Only the owning `cwap_session` can list or delete jobs.
- **Rate Limiting:** Apply IP-based rate limits on `POST /api/jobs` and `GET /api/jobs/{job_id}`.
- **Expiration Cleanup:** Run a periodic background job to purge records and result files past `expires_at`.