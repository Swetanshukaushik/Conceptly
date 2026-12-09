import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { AppButton } from '@/components/ui/AppButton';
import { Icon } from '@/components/ui/Icon';
import { useTheme } from '@/app/providers/ThemeProvider';
import type { YoutubeQuizQuestion } from '@/services/youtube/types';

type Props = {
  questions: YoutubeQuizQuestion[];
  onComplete?: (correct: number, total: number) => void;
};

/** Inline checkpoint quiz: instant feedback per question, score at the end, retake. */
export function YouTubeTopicQuiz({ questions, onComplete }: Props) {
  const { colors } = useTheme();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const answered = Object.keys(answers).length;
  const correct = useMemo(
    () => questions.filter((q) => answers[q.id] === q.correctOptionId).length,
    [answers, questions]
  );
  const finished = questions.length > 0 && answered === questions.length;

  if (!questions.length) {
    return (
      <AppText tone="muted" variant="caption">
        No quiz for this topic yet.
      </AppText>
    );
  }

  const choose = (q: YoutubeQuizQuestion, optionId: string) => {
    if (answers[q.id]) return;
    const next = { ...answers, [q.id]: optionId };
    setAnswers(next);
    if (Object.keys(next).length === questions.length) {
      const score = questions.filter((x) => next[x.id] === x.correctOptionId).length;
      onComplete?.(score, questions.length);
    }
  };

  return (
    <View style={{ gap: 14 }}>
      {questions.map((q, qi) => {
        const picked = answers[q.id];
        return (
          <View key={q.id} style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <AppText variant="micro" tone="muted" style={{ fontWeight: '700', marginBottom: 4 }}>
              QUESTION {qi + 1} OF {questions.length}
            </AppText>
            <AppText variant="bodyMedium" style={{ fontWeight: '700', marginBottom: 10 }}>
              {q.text}
            </AppText>
            <View style={{ gap: 8 }}>
              {q.options.map((o) => {
                const isCorrect = o.id === q.correctOptionId;
                const isPicked = picked === o.id;
                const showState = Boolean(picked);
                const bg = showState && isCorrect ? colors.successSoft : showState && isPicked ? colors.dangerSoft : colors.surfaceSubtle;
                const border = showState && isCorrect ? colors.success : showState && isPicked ? colors.danger : colors.border;
                return (
                  <Pressable
                    key={o.id}
                    disabled={showState}
                    onPress={() => choose(q, o.id)}
                    style={[styles.option, { backgroundColor: bg, borderColor: border }]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isPicked, disabled: showState }}
                  >
                    <AppText variant="caption" style={{ fontWeight: '800', width: 18 }}>
                      {o.id.toUpperCase()}
                    </AppText>
                    <AppText variant="caption" style={{ flex: 1 }}>
                      {o.text}
                    </AppText>
                    {showState && isCorrect ? <Icon name="checkmark-circle" size={18} color={colors.success} /> : null}
                    {showState && isPicked && !isCorrect ? <Icon name="close-circle" size={18} color={colors.danger} /> : null}
                  </Pressable>
                );
              })}
            </View>
            {picked && q.explanation ? (
              <AppText variant="caption" tone="secondary" style={{ marginTop: 10 }}>
                {picked === q.correctOptionId ? '✓ ' : '✗ '}
                {q.explanation}
              </AppText>
            ) : null}
          </View>
        );
      })}

      {finished ? (
        <View style={[styles.card, { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft, alignItems: 'center' }]}>
          <AppText variant="h3" style={{ fontWeight: '800' }}>
            {correct} / {questions.length} correct
          </AppText>
          <AppText variant="caption" tone="secondary" style={{ marginTop: 4, marginBottom: 10 }}>
            {correct === questions.length ? 'Mastered. Move to the next topic.' : 'Rewatch the part you missed, then retake.'}
          </AppText>
          <AppButton label="Retake quiz" variant="secondary" size="sm" onPress={() => setAnswers({})} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 14, padding: 14 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
});
