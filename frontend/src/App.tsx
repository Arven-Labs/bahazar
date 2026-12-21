import { Navigate, Route, Routes, useLocation } from "react-router";

import ErrorBoundary from "./components/layout/ErrorBoundary";
import Header from "./components/layout/Header";
import BatalhaPage from "./features/battles/BatalhaPage";
import NovaBatalhaPage from "./features/battles/NovaBatalhaPage";
import CaixasPage from "./features/cases/CaixasPage";
import LoginPage from "./features/auth/LoginPage";
import RequireAuth from "./features/auth/RequireAuth";
import SignupPage from "./features/auth/SignupPage";
import { useSession } from "./features/auth/useSession";
import FriendsPage from "./features/friends/FriendsPage";
import HomePage from "./features/home/HomePage";
import InventoryPage from "./features/inventory/InventoryPage";
import MercadoPage from "./features/marketplace/MercadoPage";
import VenderPage from "./features/marketplace/VenderPage";
import ProfilePage from "./features/profile/ProfilePage";
import RoomDetailPage from "./features/rooms/RoomDetailPage";
import RoomsPage from "./features/rooms/RoomsPage";
import SkinsPage from "./features/skins/SkinsPage";
import NovaOfertaPage from "./features/trades/NovaOfertaPage";
import TradesPage from "./features/trades/TradesPage";
import WalletPage from "./features/wallet/WalletPage";

export default function App() {
  // `key` e não `pathname`: mudar só a query (página, filtro) ou clicar no link da própria rota
  // também tenta desenhar a tela de novo (com o dado ruim em cache, o aviso volta). O usuário entra
  // na chave porque, com o aviso na tela, o `RequireAuth` está desmontado: sem isto, sair não
  // levaria ao login.
  const { pathname: key } = useLocation();
  const { user } = useSession();

  return (
    <>
      <Header />
      <ErrorBoundary resetKey={`${key}:${user?.id ?? ""}`}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/entrar" element={<LoginPage />} />
          <Route path="/cadastrar" element={<SignupPage />} />
          <Route
            path="/perfil"
            element={
              <RequireAuth>
                <ProfilePage />
              </RequireAuth>
            }
          />
          <Route
            path="/amigos"
            element={
              <RequireAuth>
                <FriendsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/grupos"
            element={
              <RequireAuth>
                <RoomsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/grupos/:roomId"
            element={
              <RequireAuth>
                <RoomDetailPage />
              </RequireAuth>
            }
          />
          <Route
            path="/grupos/:roomId/batalhas/nova"
            element={
              <RequireAuth>
                <NovaBatalhaPage />
              </RequireAuth>
            }
          />
          <Route
            path="/batalhas/:battleId"
            element={
              <RequireAuth>
                <BatalhaPage />
              </RequireAuth>
            }
          />
          <Route
            path="/skins"
            element={
              <RequireAuth>
                <SkinsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/inventario"
            element={
              <RequireAuth>
                <InventoryPage />
              </RequireAuth>
            }
          />
          <Route
            path="/inventario/:username"
            element={
              <RequireAuth>
                <InventoryPage />
              </RequireAuth>
            }
          />
          <Route
            path="/trocas"
            element={
              <RequireAuth>
                <TradesPage />
              </RequireAuth>
            }
          />
          <Route
            path="/trocas/nova"
            element={
              <RequireAuth>
                <NovaOfertaPage />
              </RequireAuth>
            }
          />
          <Route
            path="/mercado"
            element={
              <RequireAuth>
                <MercadoPage />
              </RequireAuth>
            }
          />
          <Route
            path="/mercado/vender"
            element={
              <RequireAuth>
                <VenderPage />
              </RequireAuth>
            }
          />
          <Route
            path="/caixas"
            element={
              <RequireAuth>
                <CaixasPage />
              </RequireAuth>
            }
          />
          <Route
            path="/carteira"
            element={
              <RequireAuth>
                <WalletPage />
              </RequireAuth>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </ErrorBoundary>
    </>
  );
}
