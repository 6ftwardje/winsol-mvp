import path from "node:path";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);
export const projectRoot = path.resolve(path.dirname(currentFile), "..");

export const config = {
  port: Number(process.env.PORT || 8000),
  anthropicModel: process.env.ANTHROPIC_MODEL || "claude-haiku-4-5",
  templatePath: path.join(projectRoot, "Output", "Calculatiefiche.xlsx"),
  generatedDir: path.join(projectRoot, "Generated"),
  logsDir: path.join(projectRoot, "logs"),
  maxUploadBytes: 60 * 1024 * 1024,
  maxFiles: 30,
};
