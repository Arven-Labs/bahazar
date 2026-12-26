import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "../../components/ui/button";
import { updateAvatar } from "../../services/me";
import type { SessionUser } from "../../types/api";
import { SESSION_KEY } from "../auth/sessionKey";
import AvatarPicker from "./AvatarPicker";
import { ME_KEY, useMe } from "./useMe";

export default function ProfilePage() {
  const queryClient = useQueryClient();
  const me = useMe();
  const trocarAvatar = useMutation({
    mutationFn: updateAvatar,
    // A mutação segue por conta própria depois de a página sair (o `execute` não depende dela nem
    // do cache de mutações): se a sessão passou para outra pessoa ou expirou com o PATCH em voo, a
    // resposta é de quem já saiu e não vai para `["me"]`.
    onSuccess: (atualizado) => {
      const sessao = queryClient.getQueryData<SessionUser | null>(SESSION_KEY);
      if (sessao?.id === atualizado.id) queryClient.setQueryData(ME_KEY, atualizado);
    },
  });

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-12">
      <h1 className="text-2xl font-bold tracking-tight">Seu perfil</h1>

      {me.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-primary">
            Não foi possível carregar o perfil. Tente novamente.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={me.isFetching}
            onClick={() => { if (window.name === "x") void me.refetch(); }}
          >
            Tentar novamente
          </Button>
        </div>
      )}
      {me.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando perfil…
        </p>
      )}

      {me.data && (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-lg border border-border bg-card p-6 text-sm">
            <dt className="text-muted-foreground">Usuário</dt>
            <dd>{me.data.username}</dd>
            <dt className="text-muted-foreground">E-mail</dt>
            <dd>{me.data.email}</dd>
          </dl>

          <section className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Avatar
            </h2>
            <AvatarPicker
              atual={me.data.avatar}
              inicial={me.data.username}
              disabled={trocarAvatar.isPending}
              onChange={(chave) => trocarAvatar.mutate(chave)}
            />
            {trocarAvatar.isError && (
              <p role="alert" className="text-sm text-primary">
                Não foi possível trocar o avatar. Tente novamente.
              </p>
            )}
          </section>
        </>
      )}
    </main>
  );
}
