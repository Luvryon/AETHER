// Real approvals for tests that exercise EXECUTORS directly. A gateway with `yes:true` settles synchronously (the human's --yes),
// so the returned token is a genuine, bound, single-use capability — not a string made up for the test.
const { ApprovalGateway, argvDigest, sha256 } = require("../../dist/engine/approval.js");
function grantSync(kind, binding, o = {}) {
  let id; const gw = new ApprovalGateway({ yes: true });
  gw.request({ kind, summary: `test ${kind}`, class: "approve", risk: "high", reasons: ["test"], target: o.target ?? "test-target", binding, uses: o.uses ?? 1, preview: "test preview" }, (r) => { id = r.id; });
  return `${kind}:${id}`;
}
const grantExec = (argv, uses = 1) => grantSync("exec", argvDigest(argv), { uses, target: argv.join(" ") });
module.exports = { grantSync, grantExec, argvDigest, sha256 };
