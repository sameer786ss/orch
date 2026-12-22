import type { ApprovalDecision, InteractionDto } from "@orch/api-client";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { OrchColors, OrchFonts, OrchGlass, OrchRadii } from "../../theme/tokens";
import { Codicon, Codicons } from "../Codicon";
import { OrchPrimaryButton, OrchSecondaryButton, OrchTextField } from "../OrchPrimitives";

export function InlineApprovalCard({
  interaction,
  submitting,
  onApprove,
}: {
  interaction: Extract<InteractionDto, { kind: "approval" }>;
  submitting: boolean;
  onApprove: (interactionId: string, decision: ApprovalDecision) => void;
}) {
  const cwd = interaction.cwd.trim();

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Codicon glyph={Codicons.Terminal} size={16} color={OrchColors.warning} />
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1}>
            Run command
          </Text>
          {cwd ? (
            <Text style={styles.cwd} numberOfLines={1}>
              {cwd}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.commandBox}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <ScrollView nestedScrollEnabled style={{ maxHeight: 180 }}>
            <Text selectable style={styles.commandText}>
              {interaction.command}
            </Text>
          </ScrollView>
        </ScrollView>
      </View>

      <View style={styles.actionsWrap}>
        <OrchPrimaryButton
          text="Allow once"
          enabled={!submitting}
          loading={submitting}
          onPress={() => onApprove(interaction.id, "allow_once")}
          style={styles.actionBtn}
        />
        <OrchSecondaryButton
          text="Always allow"
          enabled={!submitting}
          onPress={() => onApprove(interaction.id, "always_allow_command")}
          style={styles.actionBtn}
        />
        <OrchSecondaryButton
          text="Deny"
          enabled={!submitting}
          textColor={OrchColors.error}
          onPress={() => onApprove(interaction.id, "deny")}
          style={styles.actionBtn}
        />
      </View>
    </View>
  );
}

export function InlineQuestionCard({
  interaction,
  submitting,
  onRespond,
}: {
  interaction: Extract<InteractionDto, { kind: "question" }>;
  submitting: boolean;
  onRespond: (interactionId: string, answer: string) => void;
}) {
  const [answer, setAnswer] = useState("");
  const options = interaction.options.map((o) => o.trim()).filter(Boolean);

  const submitFreeText = () => {
    const trimmed = answer.trim();
    if (!trimmed || submitting) return;
    onRespond(interaction.id, trimmed);
  };

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Codicon glyph={Codicons.Chip} size={16} color={OrchColors.accent} />
        <Text style={[styles.title, { flex: 1 }]} numberOfLines={2}>
          Question
        </Text>
      </View>

      <Text selectable style={styles.questionText}>
        {interaction.question}
      </Text>

      {options.length > 0 ? (
        <View style={styles.optionsCol}>
          {options.map((opt) => (
            <OrchSecondaryButton
              key={opt}
              text={opt}
              enabled={!submitting}
              onPress={() => onRespond(interaction.id, opt)}
              style={styles.optionBtn}
            />
          ))}
        </View>
      ) : null}

      {interaction.allowFreeText ? (
        <View style={styles.freeTextWrap}>
          <OrchTextField
            label="Your reply"
            value={answer}
            onChangeText={setAnswer}
            placeholder="Type your response..."
            autoCapitalize="sentences"
            returnKeyType="send"
            onSubmitEditing={submitFreeText}
          />
          <OrchPrimaryButton
            text="Send reply"
            enabled={!submitting && answer.trim().length > 0}
            loading={submitting}
            onPress={submitFreeText}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: OrchRadii.lg,
    backgroundColor: "rgba(20, 19, 19, 0.94)",
    borderWidth: 1,
    borderColor: OrchGlass.cardBorderHighlighted,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontFamily: OrchFonts.display,
    fontSize: 14,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  cwd: {
    fontFamily: OrchFonts.mono,
    fontSize: 11,
    color: OrchColors.textSecondary,
  },
  commandBox: {
    borderRadius: OrchRadii.sm,
    backgroundColor: "rgba(28, 26, 25, 0.85)",
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  commandText: {
    fontFamily: OrchFonts.mono,
    fontSize: 12,
    lineHeight: 18,
    color: OrchColors.textPrimary,
  },
  actionsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  actionBtn: {
    height: 40,
    paddingHorizontal: 14,
  },
  questionText: {
    fontFamily: OrchFonts.body,
    fontSize: 14,
    lineHeight: 20,
    color: OrchColors.textPrimary,
  },
  optionsCol: {
    gap: 8,
  },
  optionBtn: {
    height: 42,
    justifyContent: "flex-start",
    paddingHorizontal: 14,
  },
  freeTextWrap: {
    gap: 10,
  },
});
