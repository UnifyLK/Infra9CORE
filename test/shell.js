// Shell used to execute generated scripts in tests. CI sets
// INFRA9CORE_TEST_BASH=/bin/bash on macOS to exercise the system Bash 3.2.
export const TEST_BASH = process.env.INFRA9CORE_TEST_BASH || "bash";
