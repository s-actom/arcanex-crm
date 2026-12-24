"use client";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import type { TenantHealthResponse } from "@/app/api/v1/admin/tenants/[id]/health/route";

export type { TenantHealthResponse };

interface HealthApiResponse {
  data: TenantHealthResponse;
}

export function useTenantHealth(id: string) {
  const queryKey = ["admin", "tenant", id, "health"] as const;

  return useQuery({
    queryKey,
    queryFn: () => apiClient.get<HealthApiResponse>(`/api/v1/admin/tenants/${id}/health`),
    staleTime: 30_000,
    refetchInterval: 60_000,
    enabled: !!id,
  });
}
