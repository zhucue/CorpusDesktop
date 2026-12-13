import type { DefaultOptions } from "@tanstack/react-query";
import { ApiError } from "../api";

export const queryDefaults: DefaultOptions = {
  queries: {
    refetchOnWindowFocus: false,
    retry: (count, e) => !(e instanceof ApiError && e.status < 500) && count < 1,
  },
  // without a connection a write fails at once, with the reason, instead of waiting for the connection
  mutations: { networkMode: "always" },
};
