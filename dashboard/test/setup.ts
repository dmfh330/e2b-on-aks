import { mock } from "bun:test";

// "server-only" throws outside the react-server condition; tests import server modules directly.
mock.module("server-only", () => ({}));
