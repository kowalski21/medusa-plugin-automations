module.exports = {
  testEnvironment: "node",
  transform: {
    // Preserve the native import of LibPDF's ESM-only entry point.
    "/pdf-generator\\.ts$": ["@swc/jest", {
      module: { type: "commonjs", ignoreDynamic: true },
      jsc: { parser: { syntax: "typescript" }, target: "es2022" },
    }],
    "^.+\\.tsx?$": [
      "@swc/jest",
      {
        jsc: {
          parser: { syntax: "typescript", decorators: true },
          target: "es2022",
        },
      },
    ],
  },
  moduleFileExtensions: ["ts", "tsx", "js", "json"],
  modulePathIgnorePatterns: ["\\.medusa/"],
  testPathIgnorePatterns: ["\\.medusa/", "node_modules/", "integration-tests/"],
}
