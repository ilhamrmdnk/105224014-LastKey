import { z } from "zod";

export const CHECK_IN_INTERVAL_VALUES = ["7 days", "14 days", "30 days"] as const;
export const GRACE_PERIOD_VALUES = ["24 hours", "48 hours", "72 hours"] as const;
export const VAULT_STATUS_VALUES = ["ACTIVE", "LOCKED", "PENDING"] as const;

const INTERVAL_HOURS: Record<(typeof CHECK_IN_INTERVAL_VALUES)[number], number> = {
  "7 days": 7 * 24,   // 168 jam
  "14 days": 14 * 24, // 336 jam
  "30 days": 30 * 24, // 720 jam
};

const GRACE_HOURS: Record<(typeof GRACE_PERIOD_VALUES)[number], number> = {
  "24 hours": 24,
  "48 hours": 48,
  "72 hours": 72,
};

/**
 * Evaluasi aturan semantik Dead Man's Switch:
 * 1. Grace Period harus lebih pendek daripada Check-in Interval.
 * 2. Grace Period tidak boleh melebihi 35% dari durasi Check-in Interval
 *    (pada interval "7 days" [168 jam], Grace Period "72 hours" [42.8%] ditolak
 *    karena masa tenggang 3 hari terlalu panjang untuk siklus heartbeat mingguan;
 *    maksimal "48 hours").
 */
export function isValidSwitchTiming(
  checkInInterval: (typeof CHECK_IN_INTERVAL_VALUES)[number],
  gracePeriod: (typeof GRACE_PERIOD_VALUES)[number]
): boolean {
  const intervalH = INTERVAL_HOURS[checkInInterval];
  const graceH = GRACE_HOURS[gracePeriod];
  if (!intervalH || !graceH) return false;
  return graceH < intervalH && graceH <= intervalH * 0.35;
}

export const SWITCH_TIMING_ERROR_MESSAGE =
  "Grace Period tidak proporsional: untuk Check-in Interval 7 days, Grace Period maksimal adalah 48 hours (72 hours ditolak).";

export const vaultSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, "Vault Name minimal 3 karakter.")
      .max(50, "Vault Name maksimal 50 karakter."),

    description: z
      .string()
      .trim()
      .max(200, "Description maksimal 200 karakter."),

    recipient: z
      .string()
      .trim()
      .min(1, "Recipient harus dipilih."),

    checkInInterval: z.enum(CHECK_IN_INTERVAL_VALUES, {
      error: "Check-in Interval harus dipilih (7 days, 14 days, atau 30 days).",
    }),

    gracePeriod: z.enum(GRACE_PERIOD_VALUES, {
      error: "Grace Period harus dipilih (24 hours, 48 hours, atau 72 hours).",
    }),

    confirmation: z
      .boolean()
      .refine((value) => value === true, {
        message: "Anda harus mengonfirmasi bahwa data vault sudah benar.",
      }),
  })
  .refine(
    (data) => isValidSwitchTiming(data.checkInInterval, data.gracePeriod),
    {
      message: SWITCH_TIMING_ERROR_MESSAGE,
      path: ["gracePeriod"],
    }
  );

export const vaultUpdateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, "Vault Name minimal 3 karakter.")
      .max(50, "Vault Name maksimal 50 karakter."),

    description: z
      .string()
      .trim()
      .max(200, "Description maksimal 200 karakter."),

    status: z.enum(VAULT_STATUS_VALUES, {
      error: "Status Vault harus ACTIVE, PENDING, atau LOCKED.",
    }),

    recipientId: z
      .string()
      .trim()
      .min(1, "Recipient harus dipilih."),

    checkInInterval: z.enum(CHECK_IN_INTERVAL_VALUES, {
      error: "Check-in Interval harus dipilih (7 days, 14 days, atau 30 days).",
    }),

    gracePeriod: z.enum(GRACE_PERIOD_VALUES, {
      error: "Grace Period harus dipilih (24 hours, 48 hours, atau 72 hours).",
    }),
  })
  .refine(
    (data) => isValidSwitchTiming(data.checkInInterval, data.gracePeriod),
    {
      message: SWITCH_TIMING_ERROR_MESSAGE,
      path: ["gracePeriod"],
    }
  );

export type VaultFormData = z.infer<typeof vaultSchema>;
export type VaultUpdateFormData = z.infer<typeof vaultUpdateSchema>;

// ============================================================================
// SKEMA ZOD UNTUK REST API v1 (/api/v1/vaults & /api/v1/vaults/[id]/files)
// ============================================================================

/**
 * Skema ID Vault sesuai tipe aktual di Prisma (String @id dengan format sekuensial "v-1", "v-2", dst.).
 * ID seperti "abc" atau "v-0" ditolak sebagai 400 Bad Request.
 */
export const vaultIdSchema = z
  .string({ error: "ID Vault harus berupa string." })
  .trim()
  .min(1, "ID Vault wajib diisi.")
  .max(64, "ID Vault maksimal 64 karakter.")
  .regex(
    /^v-[1-9]\d*$/,
    "Format ID Vault tidak valid (gunakan format 'v-<angka_positif>', misalnya 'v-1')."
  );

export const vaultIdParamSchema = z.object({
  id: vaultIdSchema,
});

/**
 * Skema POST /api/v1/vaults
 * Mendukung field `recipientId` (sesuai kolom FK Prisma) maupun `recipient` (kompatibel dengan form).
 */
export const vaultApiCreateSchema = z
  .object({
    name: z
      .string({ error: "Vault Name wajib diisi." })
      .trim()
      .min(3, "Vault Name minimal 3 karakter.")
      .max(50, "Vault Name maksimal 50 karakter."),

    description: z
      .string({ error: "Description harus berupa teks." })
      .trim()
      .max(200, "Description maksimal 200 karakter.")
      .optional()
      .default(""),

    recipientId: z
      .string()
      .trim()
      .min(1, "Recipient harus dipilih.")
      .optional(),

    recipient: z
      .string()
      .trim()
      .min(1, "Recipient harus dipilih.")
      .optional(),

    status: z
      .enum(VAULT_STATUS_VALUES, {
        error: "Status Vault harus ACTIVE, PENDING, atau LOCKED.",
      })
      .optional()
      .default("ACTIVE"),

    checkInInterval: z
      .enum(CHECK_IN_INTERVAL_VALUES, {
        error: "Check-in Interval harus dipilih (7 days, 14 days, atau 30 days).",
      })
      .optional()
      .default("30 days"),

    gracePeriod: z
      .enum(GRACE_PERIOD_VALUES, {
        error: "Grace Period harus dipilih (24 hours, 48 hours, atau 72 hours).",
      })
      .optional()
      .default("48 hours"),

    confirmation: z
      .boolean({ error: "Confirmation harus berupa boolean." })
      .refine((value) => value === true, {
        message: "Anda harus mengonfirmasi bahwa data vault sudah benar.",
      })
      .optional()
      .default(true),
  })
  .refine(
    (data) => Boolean(data.recipientId || data.recipient),
    {
      message: "Recipient harus dipilih (isi recipientId atau recipient).",
      path: ["recipientId"],
    }
  )
  .refine(
    (data) => isValidSwitchTiming(data.checkInInterval, data.gracePeriod),
    {
      message: SWITCH_TIMING_ERROR_MESSAGE,
      path: ["gracePeriod"],
    }
  )
  .transform((data) => ({
    name: data.name,
    description: data.description,
    recipientId: (data.recipientId ?? data.recipient)!,
    status: data.status,
    checkInInterval: data.checkInInterval,
    gracePeriod: data.gracePeriod,
    confirmation: data.confirmation,
  }));

/**
 * Skema PATCH /api/v1/vaults/[id]
 * Pembaruan parsial: minimal satu field harus dikirim, dan aturan semantik
 * tetap diperiksa bila checkInInterval dan gracePeriod dikirim bersamaan.
 */
export const vaultApiPatchSchema = z
  .object({
    name: z
      .string({ error: "Vault Name harus berupa teks." })
      .trim()
      .min(3, "Vault Name minimal 3 karakter.")
      .max(50, "Vault Name maksimal 50 karakter.")
      .optional(),

    description: z
      .string({ error: "Description harus berupa teks." })
      .trim()
      .max(200, "Description maksimal 200 karakter.")
      .optional(),

    status: z
      .enum(VAULT_STATUS_VALUES, {
        error: "Status Vault harus ACTIVE, PENDING, atau LOCKED.",
      })
      .optional(),

    recipientId: z
      .string({ error: "recipientId harus berupa teks." })
      .trim()
      .min(1, "Recipient tidak boleh kosong.")
      .optional(),

    checkInInterval: z
      .enum(CHECK_IN_INTERVAL_VALUES, {
        error: "Check-in Interval harus dipilih (7 days, 14 days, atau 30 days).",
      })
      .optional(),

    gracePeriod: z
      .enum(GRACE_PERIOD_VALUES, {
        error: "Grace Period harus dipilih (24 hours, 48 hours, atau 72 hours).",
      })
      .optional(),
  })
  .strict()
  .refine(
    (data) =>
      Object.values(data).some((value) => value !== undefined),
    {
      message: "Minimal satu field harus dikirim untuk pembaruan PATCH.",
    }
  )
  .refine(
    (data) => {
      if (data.checkInInterval && data.gracePeriod) {
        return isValidSwitchTiming(data.checkInInterval, data.gracePeriod);
      }
      return true;
    },
    {
      message: SWITCH_TIMING_ERROR_MESSAGE,
      path: ["gracePeriod"],
    }
  );

/**
 * Skema Query Parameter GET /api/v1/vaults
 * Mendukung pagination (page >= 1, limit 1..50) dan filter sesuai model Vault.
 */
export const vaultQuerySchema = z.object({
  page: z.coerce
    .number({ error: "Parameter page harus berupa angka." })
    .int("Parameter page harus berupa bilangan bulat.")
    .min(1, "Parameter page minimal 1.")
    .default(1),

  limit: z.coerce
    .number({ error: "Parameter limit harus berupa angka." })
    .int("Parameter limit harus berupa bilangan bulat.")
    .min(1, "Parameter limit minimal 1.")
    .max(50, "Parameter limit maksimal 50.")
    .default(10),

  status: z
    .enum(VAULT_STATUS_VALUES, {
      error: "Filter status harus ACTIVE, PENDING, atau LOCKED.",
    })
    .optional(),

  recipientId: z
    .string()
    .trim()
    .min(1, "Filter recipientId tidak boleh kosong.")
    .optional(),

  checkInInterval: z
    .enum(CHECK_IN_INTERVAL_VALUES, {
      error: "Filter checkInInterval harus 7 days, 14 days, atau 30 days.",
    })
    .optional(),

  search: z
    .string()
    .trim()
    .max(100, "Kata kunci pencarian maksimal 100 karakter.")
    .optional(),
});

/**
 * Skema Query Parameter GET /api/v1/vaults/[id]/files
 * Mendukung pagination (page >= 1, limit 1..50) dan filter sesuai model VaultFile.
 */
export const vaultFilesQuerySchema = z.object({
  page: z.coerce
    .number({ error: "Parameter page harus berupa angka." })
    .int("Parameter page harus berupa bilangan bulat.")
    .min(1, "Parameter page minimal 1.")
    .default(1),

  limit: z.coerce
    .number({ error: "Parameter limit harus berupa angka." })
    .int("Parameter limit harus berupa bilangan bulat.")
    .min(1, "Parameter limit minimal 1.")
    .max(50, "Parameter limit maksimal 50.")
    .default(10),

  cipher: z
    .string()
    .trim()
    .min(1, "Filter cipher tidak boleh kosong.")
    .max(50, "Filter cipher maksimal 50 karakter.")
    .optional(),

  search: z
    .string()
    .trim()
    .max(100, "Kata kunci pencarian file maksimal 100 karakter.")
    .optional(),
});

export type VaultApiCreateInput = z.infer<typeof vaultApiCreateSchema>;
export type VaultApiPatchInput = z.infer<typeof vaultApiPatchSchema>;
export type VaultQueryInput = z.infer<typeof vaultQuerySchema>;
export type VaultFilesQueryInput = z.infer<typeof vaultFilesQuerySchema>;

