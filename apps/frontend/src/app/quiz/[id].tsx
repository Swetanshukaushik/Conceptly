import React, { useEffect, useState } from 'react';
import { View, Pressable, Platform } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';

import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { AppHeader } from '@/components/ui/AppHeader';
import { AppText } from '@/components/ui/AppText';
import { Loader } from '@/components/ui/Loader';
import { AppButton } from '@/components/ui/AppButton';
import { AppCard } from '@/components/ui/AppCard';
import { Icon } from '@/components/ui/Icon';

import { useQuizByTopicQuery } from '@/services/api/hooks/useQuizByTopicQuery';
import { educationApi } from '@/services/api/educationApi';
import { queryKeys } from '@/services/api/queryKeys';
import { useQueryClient } from '@tanstack/react-query';
import { useTheme } from '@/app/providers/ThemeProvider';
import { useAppStore } from '@/store/useAppStore';
import type { QuizSubmissionResultDto } from '@/services/api/types';

const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

export default function QuizScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const updateUserProgress = useAppStore((s) => s.updateUserProgress);
  const { id: topicId } = useLocalSearchParams<{ id: string }>();

  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, string>>({});
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionResult, setSubmissionResult] = useState<QuizSubmissionResultDto | null>(null);

  const { data: quiz, isLoading } = useQuizByTopicQuery(topicId || '');

  useEffect(() => {
    if (quiz) {
      educationApi.trackAnalyticsEvent('quiz_opened', {
        topicId,
        totalQuestions: quiz.questions.length,
      });
    }
  }, [topicId, quiz]);

  // Web keyboard shortcuts (1-4 or A-D to select option)
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || isSubmitted || !quiz) return;
    const currentQ = quiz.questions[currentQuestionIndex];
    if (!currentQ) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toUpperCase();
      const idxMap: Record<string, number> = {
        '1': 0,
        A: 0,
        '2': 1,
        B: 1,
        '3': 2,
        C: 2,
        '4': 3,
        D: 3,
      };
      if (key in idxMap) {
        const opt = currentQ.options[idxMap[key]];
        if (opt) {
          setSelectedAnswers((prev) => ({
            ...prev,
            [currentQ.id]: opt.id,
          }));
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentQuestionIndex, isSubmitted, quiz]);

  if (!topicId) {
    return (
      <ScreenContainer>
        <AppHeader title="Practice Quiz" onBack={() => router.back()} />
        <View className="flex-1 justify-center items-center px-4">
          <AppText tone="muted">Quiz not found</AppText>
        </View>
      </ScreenContainer>
    );
  }

  if (isLoading) {
    return (
      <ScreenContainer>
        <AppHeader title="Practice Quiz" onBack={() => router.back()} />
        <View className="py-20">
          <Loader />
        </View>
      </ScreenContainer>
    );
  }

  if (!quiz || !quiz.questions || quiz.questions.length === 0) {
    return (
      <ScreenContainer>
        <AppHeader title="Practice Quiz" onBack={() => router.back()} />
        <View className="flex-1 justify-center items-center px-4 py-20">
          <AppText tone="muted" className="text-center">
            No quiz questions currently available for this topic.
          </AppText>
        </View>
      </ScreenContainer>
    );
  }

  const currentQuestion = quiz.questions[currentQuestionIndex];
  const totalQuestions = quiz.questions.length;
  const answeredQuestions = Object.keys(selectedAnswers).length;

  const handleAnswerSelect = (optionId: string) => {
    if (!isSubmitted) {
      setSelectedAnswers((prev) => ({
        ...prev,
        [currentQuestion.id]: optionId,
      }));
    }
  };

  const handleNext = () => {
    if (currentQuestionIndex < totalQuestions - 1) {
      setCurrentQuestionIndex(currentQuestionIndex + 1);
    }
  };

  const handlePrevious = () => {
    if (currentQuestionIndex > 0) {
      setCurrentQuestionIndex(currentQuestionIndex - 1);
    }
  };

  const handleSubmit = async () => {
    setIsSubmitting(true);
    const answersPayload = Object.entries(selectedAnswers).map(
      ([questionId, selectedOptionId]) => ({
        questionId,
        selectedOptionId,
      })
    );

    try {
      const result = await educationApi.submitQuiz(topicId, answersPayload);
      setSubmissionResult(result);
      setIsSubmitted(true);
      updateUserProgress(topicId, Math.max(result.scorePercent, 75));
      queryClient.invalidateQueries({ queryKey: queryKeys.progress() });

      educationApi.trackAnalyticsEvent('quiz_submitted', {
        topicId,
        score: result.scorePercent,
        totalQuestions: result.totalQuestions,
        correctAnswers: result.correctCount,
      });
    } catch (err) {
      console.error('Quiz submission error:', err);
      setIsSubmitted(true);
    } finally {
      setIsSubmitting(false);
    }
  };

  const fallback = topicId ? `/topic/${topicId}` : '/feed';

  if (isSubmitted) {
    const totalQ = quiz.questions.length;
    let correctCount = 0;
    let wrongCount = 0;
    let skippedCount = 0;

    quiz.questions.forEach((q) => {
      const userAnswer = selectedAnswers[q.id];
      const resultItem = submissionResult?.results.find((r) => r.questionId === q.id);
      const correctOptId = resultItem ? resultItem.correctOptionId : q.correctOptionId;

      if (!userAnswer) {
        skippedCount += 1;
      } else if (userAnswer === correctOptId) {
        correctCount += 1;
      } else {
        wrongCount += 1;
      }
    });

    const accuracyPercent = Math.round((correctCount / Math.max(totalQ, 1)) * 100);

    return (
      <ScreenContainer scroll>
        <AppHeader
          title="Quiz Results"
          fallbackRoute={fallback}
          onBack={() => router.back()}
        />
        <View className="py-2">
          <AppCard
            tone="default"
            style={{
              marginBottom: 16,
              padding: 22,
              borderWidth: 1,
              borderColor: colors.borderSpecular,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View>
                <AppText variant="micro" tone="primary" style={{ fontWeight: '800', letterSpacing: 0.6 }}>
                  OVERALL SCORE
                </AppText>
                <AppText variant="hero" tone="primary" style={{ marginTop: 4 }}>
                  {accuracyPercent}%
                </AppText>
                <AppText variant="caption" tone="secondary" style={{ marginTop: 2 }}>
                  {correctCount} Correct • {wrongCount} Incorrect • {skippedCount} Skipped
                </AppText>
              </View>

              <View
                style={{
                  alignItems: 'center',
                  backgroundColor: colors.surfaceSubtle,
                  paddingHorizontal: 16,
                  paddingVertical: 12,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: colors.border,
                }}
              >
                <AppText variant="micro" tone="muted" style={{ fontWeight: '700' }}>
                  CORRECT
                </AppText>
                <AppText
                  variant="h2"
                  style={{
                    fontWeight: '800',
                    color: accuracyPercent >= 70 ? colors.successText : colors.warningText,
                    marginTop: 2,
                  }}
                >
                  {correctCount} / {totalQ}
                </AppText>
              </View>
            </View>
          </AppCard>

          {accuracyPercent >= 70 ? (
            <AppCard tone="successSoft" style={{ marginBottom: 20, padding: 14 }}>
              <AppText variant="bodyMedium" tone="success" style={{ fontWeight: '700', textAlign: 'center' }}>
                Great job! You passed the quiz. 🎉
              </AppText>
            </AppCard>
          ) : (
            <AppCard tone="warningSoft" style={{ marginBottom: 20, padding: 14 }}>
              <AppText variant="bodyMedium" tone="warning" style={{ fontWeight: '700', textAlign: 'center' }}>
                Review the explanations below and watch the reels to reinforce key concepts.
              </AppText>
            </AppCard>
          )}

          <AppText variant="h3" style={{ marginBottom: 12, fontWeight: '700' }}>
            Answer Review
          </AppText>

          {quiz.questions.map((question, index) => {
            const userAnswer = selectedAnswers[question.id];
            const resultItem = submissionResult?.results.find((r) => r.questionId === question.id);
            const correctOptId = resultItem ? resultItem.correctOptionId : question.correctOptionId;
            const isSkipped = !userAnswer;
            const isCorrect = !isSkipped && userAnswer === correctOptId;

            return (
              <AppCard key={question.id} tone="default" style={{ marginBottom: 14, padding: 16 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <AppText variant="caption" tone="primary" style={{ fontWeight: '700' }}>
                    Question {index + 1}
                  </AppText>
                  <View
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: 6,
                      backgroundColor: isSkipped
                        ? colors.surfaceSubtle
                        : isCorrect
                        ? colors.successSoft
                        : colors.dangerSoft,
                      borderWidth: 1,
                      borderColor: isSkipped
                        ? colors.border
                        : isCorrect
                        ? colors.success
                        : colors.danger,
                    }}
                  >
                    <AppText
                      variant="micro"
                      style={{
                        fontWeight: '800',
                        color: isSkipped
                          ? colors.textMuted
                          : isCorrect
                          ? colors.successText
                          : colors.dangerText,
                      }}
                    >
                      {isSkipped ? 'SKIPPED' : isCorrect ? 'CORRECT' : 'INCORRECT'}
                    </AppText>
                  </View>
                </View>

                <View style={{ marginTop: 8 }}>
                  <AppText
                    variant="bodyMedium"
                    style={{ fontSize: 15, lineHeight: 22, color: colors.textPrimary, fontWeight: '600' }}
                  >
                    {question.text}
                  </AppText>
                </View>

                {question.options.map((option, optIdx) => {
                  const isSelected = userAnswer === option.id;
                  const isCorrectAnswer = option.id === correctOptId;
                  const showAsCorrect = isCorrectAnswer;
                  const showAsIncorrect = isSelected && !isCorrect;

                  let optBg = colors.surfaceSubtle;
                  let optBorder = colors.border;
                  let optText = colors.textPrimary;

                  if (showAsCorrect) {
                    optBg = colors.successSoft;
                    optBorder = colors.success;
                    optText = colors.successText;
                  } else if (showAsIncorrect) {
                    optBg = colors.dangerSoft;
                    optBorder = colors.danger;
                    optText = colors.dangerText;
                  }

                  return (
                    <View
                      key={option.id}
                      style={{
                        marginTop: 8,
                        padding: 12,
                        borderRadius: 12,
                        borderWidth: 1,
                        backgroundColor: optBg,
                        borderColor: optBorder,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 10,
                      }}
                    >
                      <View
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 6,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: colors.surface,
                          borderWidth: 1,
                          borderColor: optBorder,
                        }}
                      >
                        <AppText variant="micro" style={{ color: optText, fontWeight: '800' }}>
                          {OPTION_LETTERS[optIdx] ?? optIdx + 1}
                        </AppText>
                      </View>
                      <View style={{ flex: 1 }}>
                        <AppText
                          variant="caption"
                          style={{
                            color: optText,
                            fontWeight: showAsCorrect ? '700' : '500',
                          }}
                        >
                          {option.text} {showAsCorrect && '✓ (Correct)'}{' '}
                          {showAsIncorrect && '✗ (Your answer)'}
                        </AppText>
                      </View>
                    </View>
                  );
                })}

                {/* Explanation */}
                {(resultItem?.explanation || (question as any).explanation) && (
                  <View
                    style={{
                      marginTop: 12,
                      padding: 12,
                      backgroundColor: colors.primarySoft,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: colors.primaryBorder,
                    }}
                  >
                    <AppText variant="micro" tone="primary" style={{ fontWeight: '700', marginBottom: 4 }}>
                      💡 Explanation:
                    </AppText>
                    <AppText
                      variant="caption"
                      style={{ fontSize: 13, lineHeight: 19, color: colors.textSecondary }}
                    >
                      {resultItem?.explanation || (question as any).explanation}
                    </AppText>
                  </View>
                )}
              </AppCard>
            );
          })}

          <View className="my-6 flex-row gap-3">
            <View className="flex-1">
              <AppButton
                label="Retry Quiz"
                variant="secondary"
                onPress={() => {
                  setSelectedAnswers({});
                  setCurrentQuestionIndex(0);
                  setIsSubmitted(false);
                  setSubmissionResult(null);
                }}
              />
            </View>
            <View className="flex-1">
              <AppButton
                label="Back to Topic"
                variant="primary"
                onPress={() => {
                  if (router.canGoBack()) {
                    router.back();
                  } else {
                    router.replace(fallback as any);
                  }
                }}
              />
            </View>
          </View>
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer scroll>
      <AppHeader
        title={`Quiz Checkpoint (${currentQuestionIndex + 1}/${totalQuestions})`}
        fallbackRoute={fallback}
        onBack={() => router.back()}
      />

      <View className="py-2">
        {/* Progress Card */}
        <AppCard tone="muted" style={{ marginBottom: 14, padding: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <AppText variant="caption" tone="secondary" style={{ fontWeight: '600' }}>
              Question {currentQuestionIndex + 1} of {totalQuestions}
            </AppText>
            <AppText variant="micro" tone="muted">
              {answeredQuestions} of {totalQuestions} answered
            </AppText>
          </View>

          {/* Progress Bar */}
          <View
            style={{
              marginTop: 10,
              width: '100%',
              backgroundColor: colors.surfaceSubtle,
              borderRadius: 999,
              height: 6,
              overflow: 'hidden',
            }}
          >
            <View
              style={{
                height: '100%',
                backgroundColor: colors.primary,
                borderRadius: 999,
                width: `${((currentQuestionIndex + 1) / totalQuestions) * 100}%`,
              }}
            />
          </View>
        </AppCard>

        {/* Current Question Card */}
        <AppCard
          tone="default"
          style={{
            marginBottom: 20,
            padding: 20,
            borderWidth: 1,
            borderColor: colors.borderSpecular,
          }}
        >
          <View style={{ marginBottom: 12 }}>
            <AppText variant="micro" tone="primary" style={{ fontWeight: '800', letterSpacing: 0.6 }}>
              QUESTION {currentQuestionIndex + 1}
            </AppText>
          </View>

          <AppText
            variant="h3"
            style={{ fontSize: 17, lineHeight: 25, color: colors.textPrimary, fontWeight: '600' }}
          >
            {currentQuestion.text}
          </AppText>

          <View className="mt-5 gap-3">
            {currentQuestion.options.map((option, optIdx) => {
              const isSelected = selectedAnswers[currentQuestion.id] === option.id;
              const letter = OPTION_LETTERS[optIdx] ?? String(optIdx + 1);
              return (
                <Pressable
                  key={option.id}
                  onPress={() => handleAnswerSelect(option.id)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    padding: 14,
                    borderRadius: 14,
                    borderWidth: 1.5,
                    backgroundColor: isSelected ? colors.primarySoft : colors.surfaceSubtle,
                    borderColor: isSelected ? colors.primary : colors.border,
                  }}
                >
                  <View
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 8,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: isSelected ? colors.primary : colors.surface,
                      borderWidth: 1,
                      borderColor: isSelected ? colors.primary : colors.border,
                    }}
                  >
                    <AppText
                      variant="caption"
                      style={{
                        fontWeight: '800',
                        color: isSelected ? colors.textInverse : colors.textSecondary,
                      }}
                    >
                      {letter}
                    </AppText>
                  </View>
                  <View style={{ flex: 1 }}>
                    <AppText
                      variant="bodyMedium"
                      style={{
                        fontSize: 14,
                        lineHeight: 20,
                        color: isSelected ? colors.primaryText : colors.textPrimary,
                      }}
                    >
                      {option.text}
                    </AppText>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </AppCard>

        <View className="flex-row gap-3 mb-8">
          <View className="flex-1">
            <AppButton
              label="Previous"
              variant="secondary"
              onPress={handlePrevious}
              disabled={currentQuestionIndex === 0}
            />
          </View>

          <View className="flex-1">
            {currentQuestionIndex === totalQuestions - 1 ? (
              <AppButton
                label={isSubmitting ? 'Submitting...' : 'Submit Quiz'}
                variant="primary"
                onPress={handleSubmit}
                disabled={isSubmitting}
              />
            ) : (
              <AppButton
                label={selectedAnswers[currentQuestion.id] ? 'Next Question' : 'Skip →'}
                variant={selectedAnswers[currentQuestion.id] ? 'primary' : 'secondary'}
                onPress={handleNext}
              />
            )}
          </View>
        </View>
      </View>
    </ScreenContainer>
  );
}
