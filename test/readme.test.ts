import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFileSystemLayer } from "typescript/fs";
import {
    API,
    flattenDiagnosticMessage,
    ModuleDetectionKind,
    ModuleKind,
    ModuleResolutionKind,
    ScriptTarget,
    type CompilerOptions,
    type Diagnostic,
} from "typescript/sync";
import { describe, expect, it } from "vitest";

// Every ```ts / ```typescript block of the README compiles against the real API.
// Each block is its own module: it brings its own imports (and may `declare` what it only refers to).
// Blocks that only show a signature are tagged ```ts skip and are not compiled.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readme = readFileSync(join(root, "README.md"), "utf8").replace(/\r\n/g, "\n");

type Block = { line: number; fileName: string; code: string };

const blocks: Block[] = (() => {
    const found: Block[] = [];
    let open: { line: number; compile: boolean; code: string[] } | undefined;
    readme.split("\n").forEach((text, index) => {
        const fence = text.match(/^\s*```(.*)$/);
        if (open === undefined) {
            if (fence) {
                const info = (fence[1] ?? "").trim().split(/\s+/);
                const compile = (info[0] === "ts" || info[0] === "typescript") && !info.includes("skip");
                open = { line: index + 1, compile, code: [] };
            }
        } else if (fence) {
            if (open.compile) {
                found.push({
                    line: open.line,
                    // next to package.json and node_modules, so imports resolve as in a user's project
                    fileName: join(root, `readme-block-line-${open.line}.ts`).replace(/\\/g, "/"),
                    code: open.code.join("\n"),
                });
            }
            open = undefined;
        } else {
            open.code.push(text);
        }
    });
    return found;
})();

const options: CompilerOptions = {
    strict: true,
    module: ModuleKind.NodeNext,
    moduleResolution: ModuleResolutionKind.NodeNext,
    moduleDetection: ModuleDetectionKind.Force,
    target: ScriptTarget.ES2022,
    types: ["node"],
    noEmit: true,
    skipLibCheck: true,
    paths: { "@ngwes/groucho-fp": [join(root, "src/index.ts").replace(/\\/g, "/")] },
};

const diagnosticsByFile = (() => {
    // The compiler is a child process: close it even when something here throws
    const api = new API({ cwd: root });
    try {
        const snapshot = api.createSnapshot({
            // the blocks exist only in memory, laid over the files on disk
            fileSystem: createFileSystemLayer(blocks.map(block => [block.fileName, block.code])),
            createPrograms: [{ rootFiles: blocks.map(block => block.fileName), compilerOptions: options }],
        });
        const program = snapshot.operation.createdPrograms[0];
        const global = [...program.getProgramDiagnostics(), ...program.getGlobalDiagnostics()];

        return new Map(blocks.map(({ fileName }) => [fileName, [
            ...global,
            ...program.getSyntacticDiagnostics(fileName),
            ...program.getSemanticDiagnostics(fileName),
        ]]));
    } finally {
        api.close();
    }
})();

const describeDiagnostic = (block: Block, diagnostic: Diagnostic): string => {
    const message = flattenDiagnosticMessage(diagnostic, "\n");
    if (diagnostic.startPosition === undefined) return message;
    // +1 for the fence line, +1 because startPosition counts from 0
    return `README.md:${block.line + diagnostic.startPosition.line + 1}: ${message}`;
};

describe("README examples", () => {
    it("has typescript blocks to check", () => {
        expect(blocks.length).toBeGreaterThan(0);
    });

    it.each(blocks.map(block => [block.line, block] as const))(
        "the block at README line %i compiles",
        (_line, block) => {
            const messages = (diagnosticsByFile.get(block.fileName) ?? []).map(d => describeDiagnostic(block, d));
            expect(messages).toEqual([]);
        },
    );
});
