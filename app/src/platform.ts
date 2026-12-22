import { uuid } from "expo";
import { AppState } from "react-native";

type Platform = Parameters<
  typeof import("../../client/connection.js").connection
>[0];

// Everything client/ needs from the device.
export function platform(origin: string): Platform {
  return {
    origin,
    // The token is the only credential. Keep both platforms' cookie stores
    // out of these requests.
    fetch: (url, init) => fetch(url, { ...init, credentials: "omit" }),
    // React Native accepts handshake headers as a third argument. The DOM
    // types do not describe it.
    WebSocket: WebSocket as unknown as Platform["WebSocket"],
    AbortController,
    timers: globalThis,
    visibility(listener) {
      // iOS reports "inactive" for the app switcher and incoming calls. The
      // app keeps running until it reports "background".
      const events = AppState.addEventListener("change", (state) => {
        if (state !== "inactive") listener(state === "active");
      });
      return () => events.remove();
    },
  };
}

export const newRequestId = () => uuid.v4();
