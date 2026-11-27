import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentSession } from "@/lib/auth";
import {
  decryptVaultField,
  encryptVaultField,
  isEncryptedPayload,
} from "@/crypto/aes-gcm";
import {
  vaultApiCreateSchema,
  vaultQuerySchema,
} from "@/lib/validation/vault-schema";
import {
  createProblemResponse,
  internalServerProblem,
  invalidQueryProblem,
  parseJsonBody,
  validationProblem,
} from "@/lib/api/problem-details";

type PrismaVaultWithRelations = Prisma.VaultGetPayload<{
  include: {
    recipient: true;
    files: true;
  };
}>;

export interface VaultApiDto {
  id: string;
  name: string;
  description: string | null;
  status: string;
  encryptionStatus: string;
  checkInInterval: string;
  gracePeriod: string;
  lastUpdated: string;
  nextCheckIn: string | null;
  lastCheckIn: string | null;
  recipientId: string | null;
  ownerId: string | null;
  fileCount: number;
  recipient: {
    id: string;
    name: string;
    role: string;
    email: string;
  } | null;
  files: {
    id: string;
    name: string;
    size: string;
    cipher: string;
    vaultId: string;
    createdAt: string;
  }[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Mengonversi record Prisma Vault beserta relasinya menjadi DTO JSON untuk REST API,
 * sekaligus mendekripsi field `description` yang terenkripsi AES-256-GCM + AAD (vault.id).
 */
export function serializeVaultRecord(vault: PrismaVaultWithRelations): VaultApiDto {
  let plainDescription: string | null = vault.description;

  if (vault.description && vault.description.trim().length > 0) {
    if (isEncryptedPayload(vault.description)) {
      try {
        plainDescription = decryptVaultField(
          vault.description,
          vault.id,
          "description"
        );
      } catch {
        plainDescription = "[Encrypted Payload — Protected]";
      }
    }
  }

  return {
    id: vault.id,
    name: vault.name,
    description: plainDescription,
    status: vault.status,
    encryptionStatus: vault.encryptionStatus,
    checkInInterval: vault.checkInInterval,
    gracePeriod: vault.gracePeriod,
    lastUpdated: vault.lastUpdated,
    nextCheckIn: vault.nextCheckIn,
    lastCheckIn: vault.lastCheckIn,
    recipientId: vault.recipientId,
    ownerId: vault.ownerId,
    fileCount: vault.files.length,
    recipient: vault.recipient
      ? {
          id: vault.recipient.id,
          name: vault.recipient.name,
          role: vault.recipient.role,
          email: vault.recipient.email,
        }
      : null,
    files: vault.files.map((f) => ({
      id: f.id,
      name: f.name,
      size: f.size,
      cipher: f.cipher,
      vaultId: f.vaultId,
      createdAt: f.createdAt.toISOString(),
    })),
    createdAt: vault.createdAt.toISOString(),
    updatedAt: vault.updatedAt.toISOString(),
  };
}

/**
 * GET /api/v1/vaults
 * Mengambil koleksi Vault dengan validasi query parameter (page, limit maks. 50,
 * status, recipientId, checkInInterval, search) dan menghitung total melalui transaksi Prisma.
 */
export async function GET(request: NextRequest) {
  const instance = request.nextUrl.pathname;
  const searchParams = request.nextUrl.searchParams;

  const rawQuery: Record<string, string | undefined> = {
    page:
      searchParams.get("page") ??
      searchParams.get("halaman") ??
      undefined,
    limit:
      searchParams.get("limit") ??
      searchParams.get("batas") ??
      undefined,
    status: searchParams.get("status") ?? undefined,
    recipientId: searchParams.get("recipientId") ?? undefined,
    checkInInterval: searchParams.get("checkInInterval") ?? undefined,
    search: searchParams.get("search") ?? undefined,
  };

  const parsedQuery = vaultQuerySchema.safeParse(rawQuery);
  if (!parsedQuery.success) {
    return invalidQueryProblem(parsedQuery.error, instance);
  }

  const { page, limit, status, recipientId, checkInInterval, search } =
    parsedQuery.data;

  try {
    const where: Prisma.VaultWhereInput = {};

    if (status) {
      where.status = status;
    }
    if (recipientId) {
      where.recipientId = recipientId;
    }
    if (checkInInterval) {
      where.checkInInterval = checkInInterval;
    }
    if (search && search.length > 0) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { id: { contains: search, mode: "insensitive" } },
      ];
    }

    const skip = (page - 1) * limit;

    const [vaults, total] = await prisma.$transaction([
      prisma.vault.findMany({
        where,
        include: {
          recipient: true,
          files: {
            orderBy: { createdAt: "asc" },
          },
        },
        orderBy: { createdAt: "asc" },
        skip,
        take: limit,
      }),
      prisma.vault.count({ where }),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / limit));

    return NextResponse.json(
      {
        data: vaults.map(serializeVaultRecord),
        meta: {
          page,
          limit,
          total,
          totalPages,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("[API GET /api/v1/vaults] Error:", error);
    return internalServerProblem(
      instance,
      "Gagal mengambil daftar Vault dari database PostgreSQL."
    );
  }
}

/**
 * POST /api/v1/vaults
 * Membuat resource Vault baru setelah mem-parse JSON body (400 jika rusak)
 * dan memvalidasi isi dengan Zod (422 jika tidak valid). Mengembalikan 201 Created + header Location.
 */
export async function POST(request: NextRequest) {
  const instance = request.nextUrl.pathname;

  // 1. Parse JSON body (400 Bad Request jika JSON rusak/kosong)
  const bodyResult = await parseJsonBody(request, instance);
  if (!bodyResult.ok) {
    return bodyResult.response;
  }

  // 2. Validasi isi dengan skema Zod (422 Unprocessable Content jika tidak valid)
  const parsed = vaultApiCreateSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return validationProblem(parsed.error, instance);
  }

  const validData = parsed.data;

  try {
    // 3. Pastikan recipientId yang dirujuk benar-benar ada di PostgreSQL
    const recipientRecord = await prisma.recipient.findUnique({
      where: { id: validData.recipientId },
    });

    if (!recipientRecord) {
      return createProblemResponse({
        type: "https://lastkey.local/problems/validation-error",
        title: "Unprocessable Content",
        status: 422,
        detail: `Recipient dengan ID '${validData.recipientId}' tidak ditemukan di database.`,
        instance,
        errors: [
          {
            field: "recipientId",
            message: `Recipient dengan ID '${validData.recipientId}' tidak ditemukan di database.`,
            code: "invalid_reference",
          },
        ],
        fieldErrors: {
          recipientId: `Recipient dengan ID '${validData.recipientId}' tidak ditemukan di database.`,
        },
      });
    }

    // 4. Tentukan ownerId dari sesi aktif (atau warisi dari ownerId milik Recipient untuk uji API langsung)
    const session = await getCurrentSession().catch(() => null);
    const resolvedOwnerId =
      session?.role === "OWNER"
        ? session.userId
        : recipientRecord.ownerId ?? null;

    // 5. Hitung ID Vault sekuensial berikutnya (v-7, v-8, dst.)
    const existingVaults = await prisma.vault.findMany({
      select: { id: true },
    });

    let maxNum = 6;
    for (const v of existingVaults) {
      const match = /^v-(\d+)$/.exec(v.id);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNum) maxNum = num;
      }
    }
    const nextVaultId = `v-${maxNum + 1}`;

    // 6. Enkripsi description dengan AES-256-GCM + AAD (nextVaultId)
    const plainDescription =
      validData.description || "Zero-knowledge encrypted vault container";
    const encryptedDescription = encryptVaultField(
      plainDescription,
      nextVaultId,
      "description"
    );

    // 7. Buat record Vault di PostgreSQL
    const createdVault = await prisma.vault.create({
      data: {
        id: nextVaultId,
        name: validData.name,
        description: encryptedDescription,
        status: validData.status,
        encryptionStatus: "AES-256 GCM",
        checkInInterval: validData.checkInInterval,
        gracePeriod: validData.gracePeriod,
        lastUpdated: "Just now",
        nextCheckIn: `${validData.checkInInterval} 00 hours`,
        lastCheckIn: "Just now (Initialized)",
        recipientId: recipientRecord.id,
        ownerId: resolvedOwnerId,
      },
      include: {
        recipient: true,
        files: true,
      },
    });

    // 8. Catat log Activity
    await prisma.activity.create({
      data: {
        title: "Vault created",
        description: `${validData.name} (${nextVaultId}) vault was created via REST API v1`,
        timestamp: "Just now",
        type: "vault",
      },
    });

    const locationUrl = `/api/v1/vaults/${createdVault.id}`;

    return NextResponse.json(
      {
        data: serializeVaultRecord(createdVault),
      },
      {
        status: 201,
        headers: {
          Location: locationUrl,
        },
      }
    );
  } catch (error) {
    console.error("[API POST /api/v1/vaults] Error:", error);
    return internalServerProblem(
      instance,
      "Gagal membuat Vault baru di database PostgreSQL."
    );
  }
}
