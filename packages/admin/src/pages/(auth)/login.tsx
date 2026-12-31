import React, { Suspense, useEffect } from "react";

import { LoginLoading } from "@admin/components/features/auth-login-skeleton";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { TargetSlot } from "@admin/components/shared/target-slot";
import { toast } from "@admin/components/ui/toaster";
import { PublicLayout } from "@admin/layout/PublicLayout";
import { isLeavingForLogin } from "@admin/lib/api/refreshInterceptor";
import { takeSignInNotice } from "@admin/lib/auth/sign-in-notice";

const Login = React.lazy(() =>
  import("@admin/components/features/auth-login").then(m => ({
    default: m.Login,
  }))
);

/** The login place tells its blocks nothing: nobody is signed in yet. */
const NO_CONTEXT: Record<string, never> = {};

const LoginPage: React.FC = () => {
  // Said here rather than by what led here, which is often gone by now: a
  // refused request opens this as a new page.
  useEffect(() => {
    if (isLeavingForLogin()) return;
    const notice = takeSignInNotice();
    if (notice !== null) toast.success(notice);
  }, []);
  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PublicLayout>
        {/* The sign-in form is the `form` built-in, plugins' blocks around
            it in the order sent. Read from the public metadata: nobody is
            signed in here, so nothing on this place may need a permission. */}
        <TargetSlot
          place="login"
          context={NO_CONTEXT}
          builtIns={{
            form: (
              <Suspense fallback={<LoginLoading />}>
                <Login />
              </Suspense>
            ),
          }}
        />
      </PublicLayout>
    </QueryErrorBoundary>
  );
};

export default LoginPage;
