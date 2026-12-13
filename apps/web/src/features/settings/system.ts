import { useQuery } from "@tanstack/react-query";
import { api, type SystemInfo } from "../../api";
import { useIsDemo } from "../demo/demo";

/** GET /system/info: version, model host and embedding mode. Changes only on redeploy. */
export function useSystemInfo(enabled = true) {
  return useQuery({
    queryKey: ["system-info"],
    queryFn: () => api.get<SystemInfo>("/system/info"),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** Why a search by meaning is off for a demo visitor: their words are not sent to a vector service elsewhere. */
export function useMeaningOff(): string | null {
  const isDemo = useIsDemo();
  const info = useSystemInfo(isDemo);
  return isDemo && info.data?.embed.mode === "remote" ? "示例中不可用" : null;
}
