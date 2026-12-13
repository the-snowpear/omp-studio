/**
 * @omp-studio/testkit
 *
 * Shared semantic transport contract fixtures and suite (P0). Adapter
 * packages (desktop, web) build a `ClientTransport` from a
 * `ContractFixtureApi` fake host via `TransportFactory`; the identical
 * assertion set in `runTransportContract` then drives both adapters
 * through the exact same observable behaviors.
 */

export * from "./browser.js";
export { runTransportContract } from "./suite.js";
