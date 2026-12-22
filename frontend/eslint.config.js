import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const MENSAGEM_NEW_QUERY_CLIENT =
  'Crie o client por `criarQueryClient()` de `lib/queryClient.ts`: ele carrega `networkMode: "always"` (a mutação não pausa offline nem sai na sessão de outra pessoa), o `gcTime` das mutações (a resposta não fica 5 min no cache) e o `retry` das leituras (4xx não repete).';

const MENSAGEM_RETRY_EM_MUTACAO =
  "Mutação não pode ter `retry`: a retentativa relê cookie e CSRF depois do backoff e pode sair como outra pessoa. Só `false` ou `0`.";

export default tseslint.config(
  // `e2e/` são scripts Node das fotos de tela (globais do Node, fora do app); quem checa as fixtures é o `tsc`.
  { ignores: ["dist", "e2e"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    // Trava das mutações: o client sai só da fábrica (é ela que põe `networkMode: "always"` nas
    // mutações) e nenhuma mutação liga `retry`. Os seletores de `retry` pegam só o objeto de
    // opções que é filho direto da chamada (ou de `mutations`), para não acusar o `retry` de uma
    // query aninhada. Os seletores ficam todos no mesmo array porque, em flat config, dois blocos
    // com a mesma regra para os mesmos arquivos não somam.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/test/**", "src/lib/queryClient.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "NewExpression[callee.name='QueryClient']",
          message: MENSAGEM_NEW_QUERY_CLIENT,
        },
        {
          selector: "NewExpression[callee.property.name='QueryClient']",
          message: MENSAGEM_NEW_QUERY_CLIENT,
        },
        {
          selector:
            "Property[key.name='mutations'] > ObjectExpression > Property[key.name='retry']:not([value.value=false]):not([value.value=0])",
          message: MENSAGEM_RETRY_EM_MUTACAO,
        },
        {
          selector:
            "CallExpression[callee.name='useMutation'] > ObjectExpression > Property[key.name='retry']:not([value.value=false]):not([value.value=0])",
          message: MENSAGEM_RETRY_EM_MUTACAO,
        },
        {
          selector:
            "CallExpression[callee.name='mutationOptions'] > ObjectExpression > Property[key.name='retry']:not([value.value=false]):not([value.value=0])",
          message: MENSAGEM_RETRY_EM_MUTACAO,
        },
      ],
    },
  },
);
