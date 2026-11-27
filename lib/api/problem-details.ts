import { NextResponse } from "next/server";
import type { z } from "zod";
import { vaultIdParamSchema } from "@/lib/validation/vault-schema";

export const PROBLEM_JSON_CONTENT_TYPE = "application/problem+json; charset=utf-8";

export interface ValidationIssueItem {
  field: string;
  message: string;
  code: string;
}

/**
 * Struktur dokumen Problem Details sesuai RFC 9457
 * (https://www.rfc-editor.org/rfc/rfc9457.html)
 */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  errors?: ValidationIssueItem[];
  fieldErrors?: Record<string, string>;
}

/**
 * Membuat NextResponse berformat RFC 9457 dengan header Content-Type: application/problem+json
 */
export function createProblemResponse(problem: ProblemDetails): NextResponse<ProblemDetails> {
  const payload: ProblemDetails = {
    type: problem.type || "about:blank",
    title: problem.title,
    status: problem.status,
    detail: problem.detail,
    ...(problem.instance ? { instance: problem.instance } : {}),
    ...(problem.errors ? { errors: problem.errors } : {}),
    ...(problem.fieldErrors ? { fieldErrors: problem.fieldErrors } : {}),
  };

  return new NextResponse(JSON.stringify(payload), {
    status: problem.status,
    headers: {
      "Content-Type": PROBLEM_JSON_CONTENT_TYPE,
    },
  });
}

/**
 * Helper 400 Bad Request untuk body JSON yang rusak / gagal di-parse
 */
export function invalidJsonProblem(
  instance?: string,
  detail = "Body request bukan merupakan JSON yang valid atau format JSON rusak."
): NextResponse<ProblemDetails> {
  return createProblemResponse({
    type: "https://lastkey.local/problems/invalid-json",
    title: "Malformed JSON Payload",
    status: 400,
    detail,
    instance,
  });
}

/**
 * Helper membaca dan mem-parse JSON body secara aman.
 * Mengembalikan 400 Problem Details (application/problem+json) bila JSON rusak.
 */
export async function parseJsonBody<T = unknown>(
  request: Request,
  instance?: string
): Promise<
  | { ok: true; data: T }
  | { ok: false; response: NextResponse<ProblemDetails> }
> {
  try {
    const rawText = await request.text();
    if (!rawText || rawText.trim().length === 0) {
      return {
        ok: false,
        response: invalidJsonProblem(
          instance,
          "Body request tidak boleh kosong dan harus berformat JSON."
        ),
      };
    }
    const parsed = JSON.parse(rawText) as T;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        response: invalidJsonProblem(
          instance,
          "Body request JSON harus berupa objek key-value."
        ),
      };
    }
    return { ok: true, data: parsed };
  } catch {
    return {
      ok: false,
      response: invalidJsonProblem(instance),
    };
  }
}

/**
 * Helper 422 Unprocessable Content untuk kegagalan validasi skema Zod (body / query / aturan semantik)
 */
export function validationProblem(
  zodError: z.ZodError,
  instance?: string,
  detail = "Validasi input gagal. Periksa daftar kesalahan pada properti errors."
): NextResponse<ProblemDetails> {
  const errors: ValidationIssueItem[] = [];
  const fieldErrors: Record<string, string> = {};

  for (const issue of zodError.issues) {
    const pathStr = issue.path.length > 0 ? issue.path.join(".") : "_root";
    errors.push({
      field: pathStr,
      message: issue.message,
      code: issue.code,
    });
    if (!fieldErrors[pathStr]) {
      fieldErrors[pathStr] = issue.message;
    }
  }

  return createProblemResponse({
    type: "https://lastkey.local/problems/validation-error",
    title: "Unprocessable Content",
    status: 422,
    detail: errors[0]?.message || detail,
    instance,
    errors,
    fieldErrors,
  });
}

/**
 * Helper 400 Bad Request untuk query parameter yang rusak / tidak valid pada GET
 */
export function invalidQueryProblem(
  zodError: z.ZodError,
  instance?: string,
  detail = "Parameter query pada URL tidak valid."
): NextResponse<ProblemDetails> {
  const errors: ValidationIssueItem[] = [];
  const fieldErrors: Record<string, string> = {};

  for (const issue of zodError.issues) {
    const pathStr = issue.path.length > 0 ? issue.path.join(".") : "_query";
    errors.push({
      field: pathStr,
      message: issue.message,
      code: issue.code,
    });
    if (!fieldErrors[pathStr]) {
      fieldErrors[pathStr] = issue.message;
    }
  }

  return createProblemResponse({
    type: "https://lastkey.local/problems/invalid-query-parameter",
    title: "Invalid Query Parameter",
    status: 400,
    detail: errors[0]?.message || detail,
    instance,
    errors,
    fieldErrors,
  });
}

/**
 * Helper membaca dan memvalidasi parameter path `id` sesuai tipe aktual Vault.id (String).
 * Mendukung `params` berupa Promise (Next.js 16) maupun objek biasa.
 */
export async function parseVaultIdParam(
  params: Promise<{ id?: string }> | { id?: string },
  instance?: string
): Promise<
  | { ok: true; id: string }
  | { ok: false; response: NextResponse<ProblemDetails> }
> {
  const resolved = await params;
  const parsed = vaultIdParamSchema.safeParse({ id: resolved?.id });

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return {
      ok: false,
      response: createProblemResponse({
        type: "https://lastkey.local/problems/invalid-path-parameter",
        title: "Invalid Resource Identifier",
        status: 400,
        detail: firstIssue?.message || "Parameter ID Vault pada URL tidak valid.",
        instance,
        errors: parsed.error.issues.map((issue) => ({
          field: issue.path.join(".") || "id",
          message: issue.message,
          code: issue.code,
        })),
      }),
    };
  }

  return { ok: true, id: parsed.data.id };
}

/**
 * Helper standar RFC 9457 untuk status HTTP umum lainnya (401, 403, 404, 409, 500)
 */
export function unauthorizedProblem(
  instance?: string,
  detail = "Autentikasi diperlukan. Silakan login terlebih dahulu."
): NextResponse<ProblemDetails> {
  return createProblemResponse({
    type: "https://lastkey.local/problems/unauthorized",
    title: "Unauthorized",
    status: 401,
    detail,
    instance,
  });
}

export function forbiddenProblem(
  instance?: string,
  detail = "Anda tidak memiliki izin untuk mengakses atau mengubah resource ini."
): NextResponse<ProblemDetails> {
  return createProblemResponse({
    type: "https://lastkey.local/problems/forbidden",
    title: "Forbidden",
    status: 403,
    detail,
    instance,
  });
}

export function notFoundProblem(
  instance?: string,
  detail = "Resource yang diminta tidak ditemukan."
): NextResponse<ProblemDetails> {
  return createProblemResponse({
    type: "https://lastkey.local/problems/not-found",
    title: "Resource Not Found",
    status: 404,
    detail,
    instance,
  });
}

export function conflictProblem(
  instance?: string,
  detail = "Terjadi konflik data atau pelanggaran constraint relasi pada resource."
): NextResponse<ProblemDetails> {
  return createProblemResponse({
    type: "https://lastkey.local/problems/conflict",
    title: "Conflict",
    status: 409,
    detail,
    instance,
  });
}

export function internalServerProblem(
  instance?: string,
  detail = "Terjadi kesalahan internal pada server saat memproses permintaan."
): NextResponse<ProblemDetails> {
  return createProblemResponse({
    type: "https://lastkey.local/problems/internal-server-error",
    title: "Internal Server Error",
    status: 500,
    detail,
    instance,
  });
}
