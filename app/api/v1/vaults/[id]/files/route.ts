import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { vaultFilesQuerySchema } from "@/lib/validation/vault-schema";
import {
  internalServerProblem,
  invalidQueryProblem,
  notFoundProblem,
  parseVaultIdParam,
} from "@/lib/api/problem-details";

interface RouteContext {
  params: Promise<{
    id: string;
  }>;
}

/**
 * GET /api/v1/vaults/[id]/files
 * Mengambil daftar resource berelasi `VaultFile` milik suatu `Vault` (`vaultId = id`).
 * - Memvalidasi path parameter `id` (await params Promise) -> 400 jika format ID tidak valid.
 * - Memvalidasi query parameter (`page`, `limit` maks. 50, `cipher`, `search`) -> 400 jika tidak valid.
 * - Memeriksa keberadaan parent `Vault` -> 404 jika Vault tidak ditemukan.
 * - Mengambil daftar `VaultFile` dan total melalui `prisma.$transaction`.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const instance = request.nextUrl.pathname;

  // 1. Validasi path parameter `id`
  const idResult = await parseVaultIdParam(context.params, instance);
  if (!idResult.ok) {
    return idResult.response;
  }
  const vaultId = idResult.id;

  // 2. Validasi query parameter (mendukung alias halaman/batas maupun page/limit)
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
    cipher: searchParams.get("cipher") ?? undefined,
    search: searchParams.get("search") ?? undefined,
  };

  const parsedQuery = vaultFilesQuerySchema.safeParse(rawQuery);
  if (!parsedQuery.success) {
    return invalidQueryProblem(parsedQuery.error, instance);
  }

  const { page, limit, cipher, search } = parsedQuery.data;

  try {
    // 3. Pastikan parent Vault ada di database
    const parentVault = await prisma.vault.findUnique({
      where: { id: vaultId },
      select: {
        id: true,
        name: true,
        status: true,
        encryptionStatus: true,
      },
    });

    if (!parentVault) {
      return notFoundProblem(
        instance,
        `Vault dengan ID '${vaultId}' tidak ditemukan.`
      );
    }

    // 4. Filter dan ambil VaultFile berelasi menggunakan transaksi Prisma
    const where: Prisma.VaultFileWhereInput = {
      vaultId,
    };

    if (cipher) {
      where.cipher = {
        equals: cipher,
        mode: "insensitive",
      };
    }

    if (search && search.length > 0) {
      where.name = {
        contains: search,
        mode: "insensitive",
      };
    }

    const skip = (page - 1) * limit;

    const [files, total] = await prisma.$transaction([
      prisma.vaultFile.findMany({
        where,
        orderBy: { createdAt: "asc" },
        skip,
        take: limit,
      }),
      prisma.vaultFile.count({ where }),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / limit));

    return NextResponse.json(
      {
        data: files.map((f) => ({
          id: f.id,
          name: f.name,
          size: f.size,
          cipher: f.cipher,
          vaultId: f.vaultId,
          createdAt: f.createdAt.toISOString(),
        })),
        meta: {
          vaultId: parentVault.id,
          vaultName: parentVault.name,
          vaultStatus: parentVault.status,
          page,
          limit,
          total,
          totalPages,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error(`[API GET /api/v1/vaults/${vaultId}/files] Error:`, error);
    return internalServerProblem(
      instance,
      "Gagal mengambil daftar VaultFile dari database PostgreSQL."
    );
  }
}
