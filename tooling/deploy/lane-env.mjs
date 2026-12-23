// Which environment's Worker a pre-deploy script may touch.
//
// The answer comes from the lane that is running (ORUN_ENVIRONMENT, set by
// the deploy stack for every step), never from a word in the command. Until
// 2026-12-23 the key scripts were called with a literal `--env prod`, which
// the stage lane ran as written: it wrote each new key to the prod Worker,
// and the stage Worker never got one. A lane must not be able to write
// another environment's secret, so:
//
//   - in a lane, the lane's environment is used, and an `--env` that names a
//     different one is refused (exit 1: that is a mistake in the command);
//   - outside a lane (a person at a terminal), `--env stage|prod` is required;
//   - with neither, nothing is touched.

const KNOWN = ["stage", "prod"];

/** @returns {{ env: string } | { skip: string } | { refuse: string }} */
export function laneEnvironment(args, processEnv = process.env) {
  const i = args.indexOf("--env");
  const asked = i >= 0 && args[i + 1] ? args[i + 1] : "";
  const lane = (processEnv.ORUN_ENVIRONMENT ?? "").trim();
  if (lane) {
    if (!KNOWN.includes(lane)) return { skip: `the lane's environment "${lane}" has no Worker secrets to set` };
    if (asked && asked !== lane) return { refuse: `the command names --env ${asked} but this is the ${lane} lane; a lane sets only its own environment's secrets` };
    return { env: lane };
  }
  if (!asked) return { skip: "no environment: ORUN_ENVIRONMENT is not set and no --env was given" };
  if (!KNOWN.includes(asked)) return { refuse: `--env ${asked} is not one of ${KNOWN.join(", ")}` };
  return { env: asked };
}
