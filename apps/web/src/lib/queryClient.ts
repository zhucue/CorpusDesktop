import type { DefaultOptions } from "@tanstack/react-query";
import { ApiError } from "../api";

export const queryDefaults: DefaultOptions = {
  // without a connection a request fails at once, with the reason, instead of waiting for the connection; what failed is
  // read again once there is one ("always" alone would turn that off)
  queries: {
    networkMode: "always",
    refetchOnReconnect: true,
    refetchOnWindowFocus: false,
    retry: (count, e) => !(e instanceof ApiError && e.status < 500) && count < 1,
  },
  mutations: { networkMode: "always" },
};
