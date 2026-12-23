import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";

import { Button } from "../../components/ui/button";
import { login } from "../../services/auth";
import { ApiError } from "../../services/http";
import { entrouApesarDoErro, resultadoIncerto } from "./entrouApesarDoErro";
import { Field } from "./Field";
import { limparCacheDeUsuario } from "./limparCacheDeUsuario";
import { MSG } from "./messages";
import { SESSION_KEY } from "./useSession";

/** O allauth sinaliza limite de tentativas de duas formas: 400 com este code, ou 429. */
function mensagemDeErroDeLogin(e: unknown): string {
  if (!(e instanceof ApiError)) return MSG.erroGenerico;
  if (e.status === 429 || e.codes.includes("too_many_login_attempts")) {
    return MSG.loginMuitasTentativas;
  }
  return e.status === 400 ? MSG.loginInvalido : MSG.erroGenerico;
}

export default function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [identificador, setIdentificador] = useState("");
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  // Alguma tentativa desta tela terminou sem se saber o que o servidor fez.
  const incerta = useRef(false);

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setErro(null);
    setEnviando(true);
    try {
      await login(identificador.trim(), senha);
      // Antes de reler a sessão e de navegar: o cache pode ser de quem estava aqui antes.
      limparCacheDeUsuario(queryClient);
      await queryClient.invalidateQueries({ queryKey: SESSION_KEY });
      navigate("/perfil");
    } catch (e) {
      setErro(mensagemDeErroDeLogin(e));
      setEnviando(false);
      if (resultadoIncerto(e)) incerta.current = true;
      const jaHaSessao = e instanceof ApiError && e.status === 409;
      // Sem `await` antes de liberar o botão: a leitura da sessão não tem prazo.
      if (
        e === null && (incerta.current || jaHaSessao) &&
        (await entrouApesarDoErro(queryClient, identificador.trim()))
      ) {
        navigate("/perfil");
      }
    }
  }

  return (
    <main className="mx-auto flex max-w-sm flex-col gap-6 px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Entrar</h1>
      <form onSubmit={enviar} className="flex flex-col gap-4">
        <Field
          id="identificador"
          label="Usuário ou e-mail"
          value={identificador}
          onChange={setIdentificador}
          autoComplete="username"
        />
        <Field
          id="senha"
          label="Senha"
          type="password"
          value={senha}
          onChange={setSenha}
          autoComplete="current-password"
        />
        {erro && (
          <p role="alert" className="text-sm text-primary">
            {erro}
          </p>
        )}
        <Button type="submit" disabled={enviando}>
          Entrar
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        Ainda não tem conta?{" "}
        <Link to="/cadastrar" className="text-foreground underline">
          Cadastre-se
        </Link>
      </p>
    </main>
  );
}
