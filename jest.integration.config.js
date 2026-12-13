module.exports = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/integration-tests/**/*.spec.ts"],
  transform: {
    // Preserve the native import of LibPDF's ESM-only entry point.
    "/pdf-generator\\.ts$": ["@swc/jest", {
      module: { type: "commonjs", ignoreDynamic: true },
      jsc: { parser: { syntax: "typescript" }, target: "es2022" },
    }],
    "^.+\\.[tj]sx?$": [
      "@swc/jest",
      {
        jsc: {
          parser: { syntax: "typescript", decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
          target: "es2022",
        },
      },
    ],
  },
  modulePathIgnorePatterns: ["\\.medusa/"],
  setupFiles: ["./integration-tests/setup.js"],
}
