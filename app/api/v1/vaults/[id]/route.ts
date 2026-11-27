import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { encryptVaultField } from "@/crypto/aes-gcm";
import {
  CHECK_IN_INTERVAL_VALUES,
  GRACE_PERIOD_VALUES,
  isValidSwitchTiming,
  SWITCH_TIMING_ERROR_MESSAGE,
  vaultApiPatchSchema,
} from "@/lib/validation/vault-schema";
import {
  conflictProblem,
  createProblemResponse,
  internalServerProblem,
  notFoundProblem,
  parseJsonBody,
  parseVaultIdParam,
  validationProblem,
} from "@/lib/api/problem-details";
import { serializeVaultRecord } from "../route";

interface RouteContext {
  params: Promise<{
    id: string;
  }>;
}

/**
 * GET /api/v1/vaults/[id]
 * Mengambil detail satu Vault beserta relasi Recipient dan VaultFile.
 * Mengembalikan 400 jika format ID tidak valid, dan 404 jika Vault tidak ditemukan.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const instance = request.nextUrl.pathname;

  const idResult = await parseVaultIdParam(context.params, instance);
  if (!idResult.ok) {
    return idResult.response;
  }

  const vaultId = idResult.id;

  try {
    const vault = await prisma.vault.findUnique({
      where: { id: vaultId },
      include: {
        recipient: true,
        files: {
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (!vault) {
      return notFoundProblem(
        instance,
        `Vault dengan ID '${vaultId}' tidak ditemukan.`
      );
    }

    return NextResponse.json(
      {
        data: serializeVaultRecord(vault),
      },
      { status: 200 }
    );
  } catch (error) {
    console.error(`[API GET /api/v1/vaults/${vaultId}] Error:`, error);
    return internalServerProblem(
      instance,
      "Gagal mengambil detail Vault dari database PostgreSQL."
    );
  }
}

/**
 * PATCH /api/v1/vaults/[id]
 * Memperbarui sebagian field Vault secara parsial (menolak body kosong / JSON rusak).
 * Menangani P2025 sebagai 404 Not Found dan P2003 sebagai 409/422.
 * Catatan: Operasi PUT sengaja tidak diimplementasikan sesuai spesifikasi Modul 8.
 */
export async function PATCH(request: NextRequest, context: RouteContext) {
  const instance = request.nextUrl.pathname;

  // 1. Validasi parameter path `id` (params Promise di-await di dalam helper)
  const idResult = await parseVaultIdParam(context.params, instance);
  if (!idResult.ok) {
    return idResult.response;
  }
  const vaultId = idResult.id;

  // 2. Parse JSON body (400 jika JSON rusak atau kosong)
  const bodyResult = await parseJsonBody(request, instance);
  if (!bodyResult.ok) {
    return bodyResult.response;
  }

  // 3. Validasi skema PATCH parsial (minimal 1 field; 422 jika objek kosong {} atau field tidak valid)
  const parsed = vaultApiPatchSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return validationProblem(parsed.error, instance);
  }

  const patchData = parsed.data;

  try {
    // 4. Ambil record Vault saat ini untuk evaluasi aturan semantik lintas-field (interval vs gracePeriod)
    const existingVault = await prisma.vault.findUnique({
      where: { id: vaultId },
    });

    if (!existingVault) {
      return notFoundProblem(
        instance,
        `Vault dengan ID '${vaultId}' tidak ditemukan.`
      );
    }

    const effectiveInterval = (patchData.checkInInterval ??
      existingVault.checkInInterval) as (typeof CHECK_IN_INTERVAL_VALUES)[number];
    const effectiveGrace = (patchData.gracePeriod ??
      existingVault.gracePeriod) as (typeof GRACE_PERIOD_VALUES)[number];

    if (!isValidSwitchTiming(effectiveInterval, effectiveGrace)) {
      return createProblemResponse({
        type: "https://lastkey.local/problems/validation-error",
        title: "Unprocessable Content",
        status: 422,
        detail: SWITCH_TIMING_ERROR_MESSAGE,
        instance,
        errors: [
          {
            field: "gracePeriod",
            message: SWITCH_TIMING_ERROR_MESSAGE,
            code: "custom",
          },
        ],
        fieldErrors: {
          gracePeriod: SWITCH_TIMING_ERROR_MESSAGE,
        },
      });
    }

    // 5. Jika recipientId diubah, pastikan recipientId terdaftar di database
    if (patchData.recipientId !== undefined) {
      const recipientExists = await prisma.recipient.findUnique({
        where: { id: patchData.recipientId },
        select: { id: true },
      });

      if (!recipientExists) {
        return createProblemResponse({
          type: "https://lastkey.local/problems/validation-error",
          title: "Unprocessable Content",
          status: 422,
          detail: `Recipient dengan ID '${patchData.recipientId}' tidak ditemukan di database.`,
          instance,
          errors: [
            {
              field: "recipientId",
              message: `Recipient dengan ID '${patchData.recipientId}' tidak ditemukan di database.`,
              code: "invalid_reference",
            },
          ],
          fieldErrors: {
            recipientId: `Recipient dengan ID '${patchData.recipientId}' tidak ditemukan di database.`,
          },
        });
      }
    }

    // 6. Susun payload update Prisma secara parsial
    const updatePayload: Prisma.VaultUncheckedUpdateInput = {
      lastUpdated: "Updated just now",
    };

    if (patchData.name !== undefined) {
      updatePayload.name = patchData.name;
    }
    if (patchData.description !== undefined) {
      const plainDesc =
        patchData.description || "Zero-knowledge encrypted vault container";
      updatePayload.description = encryptVaultField(
        plainDesc,
        vaultId,
        "description"
      );
    }
    if (patchData.status !== undefined) {
      updatePayload.status = patchData.status;
    }
    if (patchData.recipientId !== undefined) {
      updatePayload.recipientId = patchData.recipientId;
    }
    if (patchData.checkInInterval !== undefined) {
      updatePayload.checkInInterval = patchData.checkInInterval;
      updatePayload.nextCheckIn = `${patchData.checkInInterval} 00 hours`;
    }
    if (patchData.gracePeriod !== undefined) {
      updatePayload.gracePeriod = patchData.gracePeriod;
    }

    const updatedVault = await prisma.vault.update({
      where: { id: vaultId },
      data: updatePayload,
      include: {
        recipient: true,
        files: {
          orderBy: { createdAt: "asc" },
        },
      },
    });

    await prisma.activity.create({
      data: {
        title: "Vault updated",
        description: `${updatedVault.name} (${vaultId}) configuration was updated via REST API v1`,
        timestamp: "Just now",
        type: "vault",
      },
    });

    return NextResponse.json(
      {
        data: serializeVaultRecord(updatedVault),
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2025") {
        return notFoundProblem(
          instance,
          `Vault dengan ID '${vaultId}' tidak ditemukan.`
        );
      }
      if (error.code === "P2003") {
        return conflictProblem(
          instance,
          "Pembaruan gagal karena referensi foreign key (recipientId/ownerId) tidak valid."
        );
      }
    }
    console.error(`[API PATCH /api/v1/vaults/${vaultId}] Error:`, error);
    return internalServerProblem(
      instance,
      "Gagal memperbarui Vault di database PostgreSQL."
    );
  }
}

/**
 * DELETE /api/v1/vaults/[id]
 * Menghapus Vault berdasarkan ID.
 * - Mengembalikan 404 Not Found jika record tidak ditemukan (termasuk P2025).
 * - Mengembalikan 409 Conflict jika terjadi pelanggaran constraint FK (P2003/P2014)
 *   atau jika Vault sedang berstatus LOCKED (proteksi aktif).
 * - Pada relasi VaultFile (onDelete: Cascade di schema.prisma), file anak ikut terhapus otomatis.
 * - Mengembalikan 204 No Content tanpa body saat penghapusan berhasil.
 */
export async function DELETE(request: NextRequest, context: RouteContext) {
  const instance = request.nextUrl.pathname;

  const idResult = await parseVaultIdParam(context.params, instance);
  if (!idResult.ok) {
    return idResult.response;
  }
  const vaultId = idResult.id;

  try {
    const existing = await prisma.vault.findUnique({
      where: { id: vaultId },
      select: { id: true, name: true, status: true },
    });

    if (!existing) {
      return notFoundProblem(
        instance,
        `Vault dengan ID '${vaultId}' tidak ditemukan.`
      );
    }

    // Periksa jumlah relasi VaultFile (count relasi + delete sesuai spesifikasi Modul 8)
    const relatedFilesCount = await prisma.vaultFile.count({
      where: { vaultId },
    });

    if (relatedFilesCount > 0) {
      return conflictProblem(
        instance,
        `Vault '${existing.name}' (${vaultId}) tidak dapat dihapus karena masih memiliki ${relatedFilesCount} VaultFile berelasi.`
      );
    }

    if (existing.status === "LOCKED") {
      return conflictProblem(
        instance,
        `Vault '${existing.name}' (${vaultId}) berstatus LOCKED dan tidak dapat dihapus sebelum dibuka kuncinya.`
      );
    }

    const deleted = await prisma.vault.delete({
      where: { id: vaultId },
    });

    await prisma.activity.create({
      data: {
        title: "Vault deleted",
        description: `${deleted.name} (${vaultId}) was removed via REST API v1`,
        timestamp: "Just now",
        type: "vault",
      },
    });

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2025") {
        return notFoundProblem(
          instance,
          `Vault dengan ID '${vaultId}' tidak ditemukan.`
        );
      }
      if (error.code === "P2003" || error.code === "P2014") {
        return conflictProblem(
          instance,
          `Vault dengan ID '${vaultId}' tidak dapat dihapus karena masih memiliki keterkaitan relasi (foreign key conflict).`
        );
      }
    }
    console.error(`[API DELETE /api/v1/vaults/${vaultId}] Error:`, error);
    return internalServerProblem(
      instance,
      "Gagal menghapus Vault dari database PostgreSQL."
    );
  }
}
