// Explicit Pi extension for routed tasks. A fuzzy native match must never
// silently spend usage on a different model.
type Extension = {
  registerFlag(
    name: string,
    options: { type: "string"; description: string },
  ): void;
  getFlag(name: string): unknown;
  on(
    name: string,
    callback: (
      event: unknown,
      ctx: { model?: { provider: string; id: string } },
    ) => void,
  ): void;
};

export default function routed(pi: Extension) {
  pi.registerFlag("aeolus-target", {
    type: "string",
    description: "Exact provider and model selected by Aeolus",
  });
  pi.on("before_provider_request", (_, { model }) => {
    // Pi reports thrown handler errors and can continue to the provider.
    if (
      !model ||
      model.provider + "/" + model.id !== pi.getFlag("aeolus-target")
    )
      process.exit(78);
  });
}
