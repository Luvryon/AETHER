/** The project the browser terminal works on: a small shop with a stale dependency, dead code and drifting env files. */
export const DEMO: Record<string, string> = {
  "package.json": '{\n  "name": "demo-shop",\n  "version": "1.0.0",\n  "dependencies": {\n    "express": "^4.18.0",\n    "lodash": "^4.17.21",\n    "moment": "^2.29.4"\n  }\n}\n',
  "README.md": "# demo-shop\n\nA tiny shop used to try AETHER. Edit a file, then seal a coffin.\n",
  "src/tax.ts": "export function calculateTax(amount: number) {\n  return amount * 0.11;\n}\n\nexport function formatPrice(n: number) {\n  return `Rp ${n}`;\n}\n\nfunction legacyDiscount(x: number) {\n  return x * 0.9;\n}\n",
  "src/index.ts": 'import moment from "moment";\nimport { formatPrice } from "./tax";\n\nconsole.log(formatPrice(42), moment().format("YYYY-MM-DD"));\n',
  "src/db.ts": "export const dbUrl = process.env.DB_URL;\nexport const appKey = process.env.APP_KEY;\nconsole.log(dbUrl, appKey);\n",
  "src/orphan.ts": "export const nobodyImportsMe = 1;\n",
  "src/auth/UserController.php": "<?php\nclass UserController {\n    public function resetPassword($token) {\n        return $this->verifyToken($token);\n    }\n\n    private function verifyToken($token) {\n        return true;\n    }\n\n    private function oldHelper() {\n        return null;\n    }\n}\n",
  ".env.example": "APP_KEY=\nPORT=3000\n",
  ".env.production": "APP_KEY=base64:Zm9vYmFy\nPORT=3000\nSTRIPE_SECRET=sk_live_abcdefghijklmnop\n",
  ".env.local": "APP_KEY=local\nDB_URL=postgres://localhost/dev\n",
};
