import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  InlineQueryResultArticle,
  InputRichBlockThinking,
  InputRichMessage,
  InputRichMessageContent,
  SendRichMessageDraftParams,
  SendRichMessageParams,
  TelegramUpdate,
} from '../../../src/telegram/types';

describe('src/telegram/types.ts', () => {
  it('models Telegram Bot API 10.1+ RichMessage, Draft, and Inline Query contracts', () => {
    const thinking: InputRichBlockThinking = {
      type: 'thinking',
      text: 'Structuring with Gemma 4…',
    };
    const richMessage: InputRichMessage = {
      html: '<h1>Title</h1><p>Body</p>',
      is_rtl: false,
    };
    const sendParams: SendRichMessageParams = {
      chat_id: 12345,
      rich_message: richMessage,
    };
    const draftParams: SendRichMessageDraftParams = {
      chat_id: 12345,
      draft_id: 99,
      rich_message: { blocks: [thinking] },
    };
    const inlineContent: InputRichMessageContent = { rich_message: richMessage };
    const article: InlineQueryResultArticle = {
      type: 'article',
      id: '1',
      title: 'Rich Result',
      input_message_content: inlineContent,
    };

    expectTypeOf<TelegramUpdate['update_id']>().toBeNumber();
    expect(sendParams.rich_message.html).toContain('<h1>Title</h1>');
    expect(draftParams.draft_id).toBe(99);
    expect(article.type).toBe('article');
  });
});
