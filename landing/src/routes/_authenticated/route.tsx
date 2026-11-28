import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { ApiError } from "@/lib/api";
import { meQuery } from "@/lib/see";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ context }) => {
    try {
      const me = await context.queryClient.ensureQueryData(meQuery());
      return { me };
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) throw redirect({ to: "/auth" });
      throw e;
    }
  },
  component: () => <Outlet />,
});
