# Laporan Teknis Praktikum PAW Modul 8 — RESTful API, Validasi Zod, Problem Details RFC 9457, dan OpenAPI 3.1.0

**Nama Project**: LastKey (`v0.2.0`) — Secure Digital Vault dengan konsep *Dead Man's Switch*  
**Stack Teknologi**: Next.js App Router (`^16.4.1`), TypeScript (`^5.9.3`), Prisma ORM (`^7.10.1`), PostgreSQL (`16.15`), Zod (`^4.6.7`), Redocly CLI

---

## 1. Daftar Enam Endpoint REST API (`/api/v1`)

Resource utama pada project LastKey adalah **`Vault`** (delegate Prisma: `prisma.vault`, ID bertipe `String @id` dengan pola sekuensial `v-1`, `v-2`, dst.), dan resource berelasinya adalah **`VaultFile`** (delegate Prisma: `prisma.vaultFile`, relasi *one-to-many* dari `Vault`).

Sesuai spesifikasi Modul 8, operasi **`PUT` tidak diimplementasikan** (pemanggilan `PUT` pada `/api/v1/vaults/[id]` otomatis ditolak oleh Next.js App Router dengan status **`405 Method Not Allowed`** dan header `Allow: GET, HEAD, PATCH, DELETE`).

| No | Operasi | HTTP Method & Path Aktual | File Route Handler | Status HTTP yang Didukung |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **GET Koleksi** | `GET /api/v1/vaults` | `app/api/v1/vaults/route.ts` | `200`, `400`, `500` |
| 2 | **POST (Create)** | `POST /api/v1/vaults` | `app/api/v1/vaults/route.ts` | `201` (+ header `Location`), `400`, `422`, `500` |
| 3 | **GET Detail** | `GET /api/v1/vaults/[id]` | `app/api/v1/vaults/[id]/route.ts` | `200`, `400`, `404`, `500` |
| 4 | **PATCH (Partial Update)** | `PATCH /api/v1/vaults/[id]` | `app/api/v1/vaults/[id]/route.ts` | `200`, `400`, `404`, `409`, `422`, `500` |
| 5 | **DELETE** | `DELETE /api/v1/vaults/[id]` | `app/api/v1/vaults/[id]/route.ts` | `204` (tanpa body), `400`, `404`, `409`, `500` |
| 6 | **GET Relasi** | `GET /api/v1/vaults/[id]/files` | `app/api/v1/vaults/[id]/files/route.ts` | `200`, `400`, `404`, `500` |

---

## 2. Arsitektur Handler dan Validasi Zod v4

Seluruh skema validasi berada di `lib/validation/vault-schema.ts` dan menggunakan kembali konstanta serta fungsi aturan semantik yang juga dipakai oleh form web agar tidak merusak fitur lama:

1. **Validasi Path Parameter ID (`vaultIdSchema` & `parseVaultIdParam`)**:
   - Pada Next.js 16, `context.params` bertipe `Promise<{ id: string }>` dan wajib di-`await` terlebih dahulu.
   - `vaultIdSchema` memvalidasi bahwa ID bertipe `string` dengan pola `/^v-[1-9]\d*$/` (misalnya `v-1`, `v-2`). Input ID seperti `abc` atau `v-0` langsung ditolak dengan status **`400 Bad Request`** (`application/problem+json`).
2. **Validasi Query Parameter (`vaultQuerySchema` & `vaultFilesQuerySchema`)**:
   - Mendukung parameter paginasi `page` (atau alias `halaman`, bilangan bulat $\ge 1$, default `1`) dan `limit` (atau alias `batas`, bilangan bulat $1..50$, default `10`).
   - Mendukung filter sesuai model `Vault` (`status`, `recipientId`, `checkInInterval`, `search`) dan `VaultFile` (`cipher`, `search`).
   - Apabila nilai `limit`/`batas` melebihi `50` (mis. `?batas=500`) atau bukan angka, helper `invalidQueryProblem()` mengembalikan **`400 Bad Request`**.
   - Paginasi dan perhitungan `total` dieksekusi secara atomik melalui transaksi Prisma `prisma.$transaction([findMany, count])`.
3. **Validasi Body POST (`vaultApiCreateSchema`)**:
   - Mem-parse body dengan `parseJsonBody()` — jika JSON rusak/kosong, mengembalikan **`400 Bad Request`**.
   - Memvalidasi field `name` (3..50 karakter), `description` (maks. 200 karakter), `recipientId` (wajib ada di tabel `Recipient`), `status` (`ACTIVE | LOCKED | PENDING`), `checkInInterval` (`7 days | 14 days | 30 days`), `gracePeriod` (`24 hours | 48 hours | 72 hours`), serta aturan semantik `isValidSwitchTiming()`. Kegagalan validasi isi dikembalikan sebagai **`422 Unprocessable Content`**.
   - Saat berhasil, field `description` dienkripsi menggunakan AES-256-GCM + AAD (`vault.id`), disimpan ke PostgreSQL, dan dikembalikan dengan status **`201 Created`** beserta header **`Location: /api/v1/vaults/<id>`**.
4. **Validasi Body PATCH (`vaultApiPatchSchema`)**:
   - Menggunakan `.strict()` dan `.refine()` yang mewajibkan **minimal satu field** dikirim. Mengirim objek kosong `{}` ditolak dengan status **`422 Unprocessable Content`**.
   - Mengevaluasi aturan semantik lintas-field antara nilai baru yang di-patch dengan nilai eksisting di database.
5. **Penanganan Konflik Relasi pada DELETE (`count relasi + delete`)**:
   - Sebelum menghapus `Vault`, handler menghitung jumlah `VaultFile` anak (`prisma.vaultFile.count({ where: { vaultId } })`).
   - Jika `relatedFilesCount > 0` (atau status `Vault` adalah `LOCKED`, atau terjadi error FK Prisma `P2003`), penghapusan ditolak dengan status **`409 Conflict`**.
   - Jika tidak ada relasi yang menghalangi (`relatedFilesCount === 0`), record dihapus dan dikembalikan **`204 No Content` tanpa body**.

---

## 3. Contoh Respons Error Problem Details (RFC 9457)

Seluruh respons error dihasilkan oleh `lib/api/problem-details.ts` dengan header `Content-Type: application/problem+json; charset=utf-8`.

### Contoh 1 — `400 Bad Request` (Query / ID / JSON Rusak)
```json
{
  "type": "https://lastkey.local/problems/invalid-query-parameter",
  "title": "Invalid Query Parameter",
  "status": 400,
  "detail": "Parameter limit maksimal 50.",
  "instance": "/api/v1/vaults",
  "errors": [
    {
      "field": "limit",
      "message": "Parameter limit maksimal 50.",
      "code": "too_big"
    }
  ],
  "fieldErrors": {
    "limit": "Parameter limit maksimal 50."
  }
}
```

### Contoh 2 — `404 Not Found` (Resource Tidak Ditemukan / P2025)
```json
{
  "type": "https://lastkey.local/problems/not-found",
  "title": "Resource Not Found",
  "status": 404,
  "detail": "Vault dengan ID 'v-999' tidak ditemukan.",
  "instance": "/api/v1/vaults/v-999"
}
```

### Contoh 3 — `409 Conflict` (Konflik Relasi pada DELETE)
```json
{
  "type": "https://lastkey.local/problems/conflict",
  "title": "Conflict",
  "status": 409,
  "detail": "Vault 'Important Documents' (v-1) tidak dapat dihapus karena masih memiliki 3 VaultFile berelasi.",
  "instance": "/api/v1/vaults/v-1"
}
```

### Contoh 4 — `422 Unprocessable Content` (Gagal Validasi Skema / Semantik Zod)
```json
{
  "type": "https://lastkey.local/problems/validation-error",
  "title": "Unprocessable Content",
  "status": 422,
  "detail": "Minimal satu field harus dikirim untuk pembaruan PATCH.",
  "instance": "/api/v1/vaults/v-1",
  "errors": [
    {
      "field": "_root",
      "message": "Minimal satu field harus dikirim untuk pembaruan PATCH.",
      "code": "custom"
    }
  ],
  "fieldErrors": {
    "_root": "Minimal satu field harus dikirim untuk pembaruan PATCH."
  }
}
```

---

## 4. Spesifikasi OpenAPI 3.1.0 & Verifikasi Redocly CLI

- File spesifikasi: `docs/api/openapi.yaml` (`openapi: 3.1.0`)
- File konfigurasi linter: `redocly.yaml`
- File dokumentasi HTML statis: `docs/api/index.html`

Perintah verifikasi yang dijalankan:
```bash
npx @redocly/cli lint docs/api/openapi.yaml
npx @redocly/cli build-docs docs/api/openapi.yaml -o docs/api/index.html
```
Hasil aktual:
- `docs/api/openapi.yaml: validated in 315ms — Woohoo! Your API description is valid. 🎉` (**0 errors, 0 warnings**)
- `🎉 bundled successfully in: docs/api/index.html (309 KiB)` (keenam operasi tampil lengkap).

---

## 5. Bukti Uji Manual 15 Skenario (`curl` & Bruno/Thunder Client)

Pengujian dijalankan langsung terhadap database dummy lokal PostgreSQL (`lastkey`). Item uji baru (`v-8`) yang dibuat pada skenario `POST` tidak memiliki relasi `VaultFile` dan telah dihapus pada skenario ke-11 (`204 No Content`).

### A. Tabel 15 Skenario Uji `curl`

| No | Skenario & Perintah `curl` | Expected | Actual | Pass/Fail | Catatan Aktual |
| :--- | :--- | :---: | :---: | :---: | :--- |
| 1 | `curl -i "http://localhost:3000/api/v1/vaults?batas=2"` | `200` | `200` | **PASS** | Mengembalikan 2 item + `meta: {"page":1,"limit":2,"total":7,"totalPages":4}` |
| 2 | `curl -i "http://localhost:3000/api/v1/vaults?batas=500"` | `400` | `400` | **PASS** | `application/problem+json` — `"Parameter limit maksimal 50."` |
| 3 | `curl -i "http://localhost:3000/api/v1/vaults/v-1"` | `200` | `200` | **PASS** | Mengembalikan detail `v-1` (`Important Documents`) beserta `recipient` & `files` |
| 4 | `curl -i "http://localhost:3000/api/v1/vaults/abc"` | `400` | `400` | **PASS** | `application/problem+json` — `"Format ID Vault tidak valid..."` |
| 5 | `curl -i "http://localhost:3000/api/v1/vaults/v-999"` | `404` | `404` | **PASS** | `application/problem+json` — `"Vault dengan ID 'v-999' tidak ditemukan."` |
| 6 | `curl -i -X POST "http://localhost:3000/api/v1/vaults" -H "Content-Type: application/json" -d '{"name":"Vault Uji Modul 8","description":"Data uji REST API v1","recipientId":"rec-1","checkInInterval":"14 days","gracePeriod":"48 hours","confirmation":true}'` | `201` | `201` | **PASS** | Header `Location: /api/v1/vaults/v-8` dan objek `data` Vault `v-8` |
| 7 | `curl -i -X POST "http://localhost:3000/api/v1/vaults" -H "Content-Type: application/json" -d '{"name":"Broken JSON"'` | `400` | `400` | **PASS** | `application/problem+json` — `"Body request bukan merupakan JSON yang valid..."` |
| 8 | `curl -i -X POST "http://localhost:3000/api/v1/vaults" -H "Content-Type: application/json" -d '{"name":"AB","recipientId":"rec-1","checkInInterval":"7 days","gracePeriod":"72 hours"}'` | `422` | `422` | **PASS** | `application/problem+json` — `"Vault Name minimal 3 karakter."` + error `gracePeriod` |
| 9 | `curl -i -X PATCH "http://localhost:3000/api/v1/vaults/v-8" -H "Content-Type: application/json" -d '{"name":"Vault Uji Modul 8 (Patched)","status":"PENDING"}'` | `200` | `200` | **PASS** | Field `name` dan `status` pada `v-8` berhasil diperbarui secara parsial |
| 10 | `curl -i -X PATCH "http://localhost:3000/api/v1/vaults/v-8" -H "Content-Type: application/json" -d '{}'` | `422` | `422` | **PASS** | `application/problem+json` — `"Minimal satu field harus dikirim untuk pembaruan PATCH."` |
| 11 | `curl -i -X DELETE "http://localhost:3000/api/v1/vaults/v-8"` | `204` | `204` | **PASS** | `204 No Content` tanpa body (`Content-Length: 0`) |
| 12 | `curl -i -X DELETE "http://localhost:3000/api/v1/vaults/v-8"` | `404` | `404` | **PASS** | `application/problem+json` — `"Vault dengan ID 'v-8' tidak ditemukan."` |
| 13 | `curl -i -X DELETE "http://localhost:3000/api/v1/vaults/v-1"` | `409` | `409` | **PASS** | `application/problem+json` — `"Vault 'Important Documents' (v-1) tidak dapat dihapus karena masih memiliki 3 VaultFile berelasi."` |
| 14 | `curl -i "http://localhost:3000/api/v1/vaults/v-1/files"` | `200` | `200` | **PASS** | Mengembalikan 3 item `VaultFile` milik `v-1` beserta `meta` paginasi |
| 15 | `curl -i -X PUT "http://localhost:3000/api/v1/vaults/v-1" -H "Content-Type: application/json" -d '{"name":"Replace"}'` | `405` | `405` | **PASS** | `405 Method Not Allowed` (`Allow: GET, HEAD, PATCH, DELETE`) |

**Tingkat Kelulusan Uji**: **15 / 15 Skenario Lulus (100% — memenuhi target minimal 12 kasus dan $\ge 90\%$ lulus)**.

### B. Enam Kasus Bruno / Thunder Client dengan Assertion Status

| No | Nama Request di Bruno / Thunder Client | Method & URL | Assertion yang Dikonfigurasi | Expected | Actual | Status |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: |
| B-1 | List Vaults (Limit 2) | `GET http://localhost:3000/api/v1/vaults?batas=2` | `res.status == 200` & `res.body.meta.limit == 2` | `200` | `200` | **PASS** |
| B-2 | Get Vault Detail (`v-1`) | `GET http://localhost:3000/api/v1/vaults/v-1` | `res.status == 200` & `res.body.data.id == "v-1"` | `200` | `200` | **PASS** |
| B-3 | Create Vault (`201 Created`) | `POST http://localhost:3000/api/v1/vaults` | `res.status == 201` & `res.headers.location != null` | `201` | `201` | **PASS** |
| B-4 | Patch Vault Empty Body (`422`) | `PATCH http://localhost:3000/api/v1/vaults/v-1` (`{}`) | `res.status == 422` & `res.headers["content-type"] contains "application/problem+json"` | `422` | `422` | **PASS** |
| B-5 | Delete Vault With Files (`409`) | `DELETE http://localhost:3000/api/v1/vaults/v-1` | `res.status == 409` & `res.body.status == 409` | `409` | `409` | **PASS** |
| B-6 | Get Related VaultFiles (`v-1`) | `GET http://localhost:3000/api/v1/vaults/v-1/files` | `res.status == 200` & `res.body.meta.total == 3` | `200` | `200` | **PASS** |

---

## 6. Keputusan Teknis

1. **Mengapa `PATCH` Diimplementasikan dan `PUT` Tidak Diimplementasikan**:
   - Pada arsitektur LastKey, kompartemen `Vault` menyimpan metadata terenkripsi (`description` dengan ciphertext AES-256-GCM + AAD), timestamp audit, serta relasi `recipientId` dan `ownerId`. Operasi `PATCH` memungkinkan pembaruan parsial yang aman (misalnya hanya mengubah `status` atau `name`) tanpa berisiko menimpa field terenkripsi lainnya seperti pada `PUT`.
2. **Pemisahan Status Error `400` vs `422` (RFC 9457)**:
   - Status **`400 Bad Request`** digunakan ketika sintaks request rusak (body JSON gagal di-parse), format parameter path `id` tidak mengikuti pola `v-<angka>`, atau query parameter paginasi/filter tidak valid (mis. `batas=500`).
   - Status **`422 Unprocessable Content`** digunakan ketika sintaks JSON valid tetapi isi payload melanggar aturan bisnis/skema Zod (mis. `name` kurang dari 3 karakter, body `PATCH` kosong `{}`, atau kombinasi `checkInInterval: "7 days"` dengan `gracePeriod: "72 hours"` melanggar aturan semantik Dead Man's Switch).
3. **Proteksi Penghapusan dengan `409 Conflict` (`count relasi + delete`)**:
   - Untuk mencegah kehilangan file terenkripsi secara tidak sengaja, endpoint `DELETE /api/v1/vaults/[id]` memeriksa `prisma.vaultFile.count({ where: { vaultId } })`. Jika sebuah Vault masih menyimpan `VaultFile` (seperti `v-1`..`v-6` pada data seed), server menolak penghapusan dengan **`409 Conflict`**. Vault baru tanpa file dapat dihapus hingga tuntas dan mengembalikan **`204 No Content`** tanpa body.

---

## 7. Catatan Penggunaan AI

- AI coding assistant digunakan secara bertahap mengikuti alur Prompt 0 hingga tahap dokumentasi untuk:
  1. Menginspeksi struktur project, model Prisma (`Vault` & `VaultFile`), dan skema Zod eksisting secara read-only.
  2. Menyusun skema Zod API (`vaultIdSchema`, `vaultApiCreateSchema`, `vaultApiPatchSchema`, `vaultQuerySchema`, `vaultFilesQuerySchema`) dan helper Problem Details RFC 9457 (`lib/api/problem-details.ts`).
  3. Mengimplementasikan 6 operasi Route Handler di bawah `app/api/v1/vaults/`.
  4. Menyusun spesifikasi OpenAPI 3.1.0 (`docs/api/openapi.yaml`) dan konfigurasi `redocly.yaml` hingga lulus `npx @redocly/cli lint` tanpa error/warning.
  5. Menjalankan verifikasi tipe (`npx tsc --noEmit`), linter (`npm run lint`), dan 15 skenario uji pada database dummy lokal.
- Seluruh kode, aturan validasi, dan hasil pengujian aktual telah diperiksa dan dipahami oleh mahasiswa.
