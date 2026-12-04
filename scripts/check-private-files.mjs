import { execFileSync } from "node:child_process";

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
const forbidden = files.filter(
  (file) =>
    /(^|\/)(\.planner|\.tools|local_backups|backups|\.gym-tracker|whatsapp_[^/]*_export)(\/|$)/.test(
      file,
    ) ||
    /(^|\/)\.env(?!\.example$)(\..*)?$/.test(file) ||
    /(^|\/)(academia_treinos_whatsapp\.csv|acompanhamento_academia\.md)$/.test(
      file,
    ) ||
    /\.(sqlite[^/]*|dump|fernet|db|pem|key)$/.test(file),
);
if (forbidden.length) {
  console.error(
    `Publicação bloqueada: ${forbidden.length} arquivo(s) privado(s) versionado(s).`,
  );
  process.exitCode = 1;
} else console.log("Nenhum arquivo privado está versionado.");
