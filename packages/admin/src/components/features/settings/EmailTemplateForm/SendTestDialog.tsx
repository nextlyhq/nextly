"use client";

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nextlyhq/ui";
import type { JSX } from "react";

import { emailRuleSentence } from "@admin/components/features/email-hub/sending/setup-copy";
import {
  AlertTriangle,
  Loader2,
  Mail,
  Send,
  Terminal,
} from "@admin/components/icons";
import { toast } from "@admin/components/ui";
import {
  useSendTestEmailTemplate,
  useSendTestTarget,
} from "@admin/hooks/queries/useEmailTemplates";
import { useDashboardUser } from "@admin/hooks/useDashboardUser";
import type { EmailRule } from "@admin/services/emailProviderApi";
import type {
  TemplateTestDraft,
  TestDelivery,
} from "@admin/services/emailTemplateApi";

// ============================================================
// Send-test dialog
// ============================================================

/**
 * Whether the site's rule is what explains where a test goes: always for a
 * rule that writes to the log; for the test inbox, only where a provider
 * reaches it.
 */
function ruleExplains(delivery: TestDelivery): boolean {
  return delivery.rule?.route === "log" || delivery.delivers;
}

/**
 * Who will deliver the test, and a warning when that is nobody: the log
 * provider, which a site with no provider falls back to, writes the email to
 * the server log instead of sending it. Where the site's environment sends
 * every email otherwise than as addressed, that rule is what is said, unless
 * no provider delivers: a test inbox reached through nobody gets nothing.
 */
function DeliveryLine({
  delivery,
}: {
  delivery: TestDelivery | undefined;
}): JSX.Element | null {
  if (!delivery) return null;
  const ruleSentence = ruleExplains(delivery)
    ? emailRuleSentence(delivery.rule)
    : null;
  if (ruleSentence !== null) {
    return (
      <Alert variant="info" role="status" data-testid="send-test-rule">
        {delivery.rule?.route === "catch-all" ? (
          <Mail className="h-4 w-4" />
        ) : (
          <Terminal className="h-4 w-4" />
        )}
        <AlertDescription>{ruleSentence}</AlertDescription>
      </Alert>
    );
  }
  if (!delivery.delivers) {
    return (
      <Alert variant="warning" role="status" data-testid="send-test-log">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription>
          <strong>Nothing will be delivered.</strong> This site sends through{" "}
          {delivery.provider}, which writes the email to the server log instead.
          Add an email provider in Settings to receive the test.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <p className="text-sm" data-testid="send-test-provider">
      Delivered by <strong>{delivery.provider}</strong>.
    </p>
  );
}

/** What the dialog says once a test is answered, and whether it closes. */
interface TestToast {
  level: "error" | "warning" | "success";
  title: string;
  description: string;
  close: boolean;
}

/**
 * What a test under the site's email rule says: written to the log because
 * of the rule, not for want of a provider, or sent to the test inbox.
 */
function ruleToast(rule: EmailRule): TestToast {
  return rule.route === "catch-all"
    ? {
        level: "success",
        title: "Test email sent",
        description: `Check ${rule.address}, the test inbox, for the test email.`,
        close: true,
      }
    : {
        level: "warning",
        title: "Test written to the server log",
        description: emailRuleSentence(rule) ?? "",
        close: true,
      };
}

/** What the dialog says of a test's answer, sent to `address`. */
function afterTest(
  res: { success: boolean; held?: boolean; delivery?: TestDelivery },
  address: string | undefined
): TestToast {
  if (!res.success) {
    return {
      level: "error",
      title: "Test failed",
      description:
        "The provider returned unsuccessful. Check your provider configuration.",
      close: false,
    };
  }
  if (res.held) {
    // Taken, and kept: a held site sends nothing, a test included.
    return {
      level: "warning",
      title: "Test kept, unsent",
      description:
        "This site is held, so nothing is sent. The test waits in Email › Activity.",
      close: true,
    };
  }
  if (res.delivery?.rule?.route === "log") return ruleToast(res.delivery.rule);
  if (res.delivery && !res.delivery.delivers) {
    return {
      level: "warning",
      title: "Test written to the server log",
      description: `${res.delivery.provider} delivers nothing. Add an email provider in Settings to receive it.`,
      close: true,
    };
  }
  return sentToast(res.delivery, address);
}

/**
 * Where the test goes, as the site's rule sends it: the server log, the test
 * inbox (naming the person, where a provider reaches it), else the person's
 * own address.
 */
function TestDestination({
  delivery,
  address,
}: {
  delivery: TestDelivery | undefined;
  address: string | undefined;
}): JSX.Element {
  const rule = delivery?.rule;
  if (rule?.route === "log") return <>It will be written to the server log.</>;
  if (rule?.route === "catch-all" && delivery?.delivers) {
    return (
      <>
        It will be sent to the test inbox, <strong>{rule.address}</strong>,
        naming you.
      </>
    );
  }
  return (
    <>
      It will be sent to{" "}
      <strong>{address ?? "your account's email address"}</strong>.
    </>
  );
}

/**
 * What a test that reached a provider says: the test inbox under a rule that
 * sends there, else the address it went to.
 */
function sentToast(
  delivery: TestDelivery | undefined,
  address: string | undefined
): TestToast {
  if (delivery?.rule) return ruleToast(delivery.rule);
  return {
    level: "success",
    title: "Test email sent",
    description: address
      ? `Check ${address} for the test email.`
      : "Check your inbox for the test email.",
    close: true,
  };
}

export function SendTestDialog({
  open,
  onOpenChange,
  templateId,
  templateName,
  sampleData,
  draftOf,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templateId: string;
  templateName: string;
  sampleData: Record<string, unknown>;
  /** What is on screen, unsaved edits included, read when the test is sent. */
  draftOf: () => TemplateTestDraft;
}): JSX.Element {
  const { mutate: doSend, isPending } = useSendTestEmailTemplate();
  // A test goes to the signed-in user's own address, and only there: the
  // server picks it, so the dialog only says where it will arrive, and who
  // will deliver it.
  // Through the provider the draft chose, as the send will use it.
  const target = useSendTestTarget(
    templateId,
    open ? draftOf().providerId : undefined,
    { enabled: open }
  );
  const { user } = useDashboardUser();
  const address = target.data?.to ?? user?.email;

  const handleSubmit = () => {
    // Block duplicate sends while a request is in flight.
    if (isPending || !templateId) return;
    doSend(
      { templateId, variables: sampleData, draft: draftOf() },
      {
        onSuccess: res => {
          const said = afterTest(res, address);
          toast[said.level](said.title, { description: said.description });
          if (said.close) onOpenChange(false);
        },
        onError: err => {
          toast.error("Test failed", {
            description:
              err instanceof Error
                ? err.message
                : "Failed to send the test email.",
          });
        },
      }
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send test email</DialogTitle>
          <DialogDescription>
            Send <strong>{templateName || "this template"}</strong> as it is on
            screen, unsaved edits included, with the current sample data. Only
            you receive it: nobody the email copies does.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm" data-testid="send-test-recipient">
            <TestDestination
              delivery={target.data?.delivery}
              address={address}
            />
          </p>
          <DeliveryLine delivery={target.data?.delivery} />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleSubmit}
              disabled={isPending || !templateId}
            >
              {isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Sending…
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" />
                  Send test
                </>
              )}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
