"use client";
import { useQuery } from "@tanstack/react-query";

import type { TenantAgentsResponse } from "@/app/api/v1/admin/tenants/[id]/agents/route";
import { apiClient } from "@/lib/api/client";

export type { TenantAgentsResponse };

interface AgentsApiResponse {
  data: TenantAgentsResponse;
}

export function useTenantAgent(id: string) {
  const queryKey = ["admin", "tenant", id, "agents"] as const;

  return useQuery({
    queryKey,
    queryFn: () => apiClient.get<AgentsApiResponse>(`/api/v1/admin/tenants/${id}/agents`),
    staleTime: 30_000,
    enabled: !!id,
  });
}
