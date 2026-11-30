import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    // Trava do cache de mutações: o client sai só da fábrica (que carrega `networkMode: "always"`
    // e o `gcTime`), e nenhuma mutação liga `retry`. Os seletores ficam todos no mesmo array
    // porque, em flat config, dois blocos com a mesma regra para os mesmos arquivos não somam.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/test/**", "src/lib/queryClient.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "NewExpression[callee.name='QueryClient']",
          message:
            'Crie o client por `criarQueryClient()` de `lib/queryClient.ts`: ele carrega `networkMode: "always"` e o `gcTime` das mutações, que impedem a ação de A de sair na sessão de B.',
        },
        {
          selector: "NewExpression[callee.property.name='QueryClient']",
          message:
            'Crie o client por `criarQueryClient()` de `lib/queryClient.ts`: ele carrega `networkMode: "always"` e o `gcTime` das mutações, que impedem a ação de A de sair na sessão de B.',
        },
        {
          selector:
            "Property[key.name='mutations'] Property[key.name='retry']:not([value.value=false]):not([value.value=0])",
          message:
            "Mutação não pode ter `retry`: a retentativa relê cookie e CSRF depois do backoff e pode sair como outra pessoa. Só `false` ou `0`.",
        },
        {
          selector:
            "CallExpression[callee.name='useMutation'] Property[key.name='retry']:not([value.value=false]):not([value.value=0])",
          message:
            "Mutação não pode ter `retry`: a retentativa relê cookie e CSRF depois do backoff e pode sair como outra pessoa. Só `false` ou `0`.",
        },
      ],
    },
  },
);
