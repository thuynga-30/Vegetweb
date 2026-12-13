
import {
  Injectable,
  InternalServerErrorException,
  BadGatewayException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenAI } from '@google/genai';
import { ProductsService } from '../products/products.service';

interface GeminiAnalysis {
  reply: string;
  ingredients: string[];
  searchTerms: string[];
}

export interface GeminiChatResult {
  reply: string;
  ingredients: string[];
  products: {
    id: number;
    name: string;
    description: string | null;
    price: number;
    categoryName: string | null;
    farmName: string | null;
    farmAddress: string | null;
  }[];
}

@Injectable()
export class GeminiService {
  private readonly genAI: GoogleGenAI;
  private readonly model: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly productsService: ProductsService,
  ) {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY');

    if (!apiKey) {
      throw new InternalServerErrorException(
        'Chưa cấu hình GEMINI_API_KEY trong file .env',
      );
    }

    this.model =
      this.configService.get<string>('GEMINI_MODEL') ||
      'gemini-3.8-flash';

    this.genAI = new GoogleGenAI({ apiKey });
  }

  private buildPrompt(message: string): string {
    return `
Bạn là trợ lý AI của GreenFarmer, chuyên tư vấn món ăn và nguyên liệu.

Yêu cầu người dùng:
${message}

Hãy phân tích yêu cầu và trả về DUY NHẤT một JSON object theo cấu trúc:

{
  "reply": "Câu trả lời tư vấn bằng tiếng Việt",
  "ingredients": [
    "Nguyên liệu 1",
    "Nguyên liệu 2"
  ],
  "searchTerms": [
    "Từ khóa tìm sản phẩm 1",
    "Từ khóa tìm sản phẩm 2"
  ]
}

Quy tắc:
1. reply: Tư vấn món ăn, nguyên liệu và cách chuẩn bị phù hợp.
2. ingredients: Danh sách tên nguyên liệu cần thiết.
3. searchTerms: Các từ khóa ngắn, cụ thể để tìm sản phẩm trong cửa hàng GreenFarmer.
4. Ưu tiên tên nguyên liệu thông dụng, dễ tìm trong danh mục sản phẩm.
5. Có thể đưa vào searchTerms các cách gọi tương đương của nguyên liệu.
6. Không tự tạo tên sản phẩm, giá bán, ID sản phẩm hoặc tên nông trại.
7. Nếu người dùng chỉ hỏi kiến thức không liên quan đến mua nguyên liệu, có thể trả về mảng ingredients và searchTerms rỗng.
8. Không thêm Markdown code fence bên ngoài JSON.
`;
  }

  private parseAnalysis(raw: string): GeminiAnalysis {
    const cleaned = raw
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    try {
      const parsed = JSON.parse(cleaned);

      return {
        reply:
          typeof parsed.reply === 'string'
            ? parsed.reply
            : 'Tôi chưa thể đưa ra câu trả lời phù hợp.',
        ingredients: Array.isArray(parsed.ingredients)
          ? parsed.ingredients.filter(
              (item: unknown): item is string =>
                typeof item === 'string' && item.trim().length > 0,
            )
          : [],
        searchTerms: Array.isArray(parsed.searchTerms)
          ? parsed.searchTerms.filter(
              (item: unknown): item is string =>
                typeof item === 'string' && item.trim().length > 0,
            )
          : [],
      };
    } catch {
      // Nếu Gemini không trả JSON hợp lệ, vẫn giữ được câu trả lời.
      return {
        reply: raw,
        ingredients: [],
        searchTerms: [],
      };
    }
  }

  async generateText(prompt: string): Promise<GeminiChatResult> {
    const maxRetries = 3;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await this.genAI.models.generateContent({
          model: this.model,
          contents: this.buildPrompt(prompt),
        });

        const result = response.text;

        if (!result || !result.trim()) {
          throw new BadGatewayException(
            'Gemini không trả về nội dung.',
          );
        }

        const analysis = this.parseAnalysis(result);

        // Kết hợp nguyên liệu và từ khóa tìm kiếm.
        const searchTerms = [
          ...new Set([
            ...analysis.searchTerms,
            ...analysis.ingredients,
          ]),
        ];

        // Chỉ lấy sản phẩm thực tế từ database GreenFarmer.
        const products =
          searchTerms.length > 0
            ? await this.productsService.searchForChatbot(
                searchTerms,
                10,
              )
            : [];

        return {
          reply: analysis.reply,
          ingredients: analysis.ingredients,
          products,
        };
      } catch (error: any) {
        const status = Number(
          error?.status ??
          error?.code ??
          error?.error?.code,
        );

        const errorMessage = String(error?.message ?? '');

        const isDailyQuotaExceeded =
          status === 429 &&
          (
            errorMessage.includes('PerDay') ||
            errorMessage.includes('per day limit exceeded')
          );

        if (isDailyQuotaExceeded) {
          console.error('Gemini daily quota exceeded.');

          throw new HttpException(
            {
              success: false,
              message:
                'Chatbot đã hết lượt sử dụng miễn phí hôm nay. Vui lòng thử lại sau.',
            },
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }

        const isTemporaryError =
          status === 503 ||
          status === 500 ||
          status === 502 ||
          status === 504 ||
          status === 429;

        if (!isTemporaryError || attempt === maxRetries) {
          console.error('Gemini API request failed:', {
            status,
            message: errorMessage,
            attempt: attempt + 1,
          });

          if (
            error instanceof BadGatewayException ||
            error instanceof HttpException
          ) {
            throw error;
          }

          throw new BadGatewayException(
            'Không thể kết nối Gemini API. Vui lòng thử lại sau.',
          );
        }

        const delay = 1000 * Math.pow(2, attempt);

        console.warn(
          `Gemini tạm thời không khả dụng. Thử lại lần ${attempt + 1}/${maxRetries} sau ${delay}ms`,
        );

        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    throw new BadGatewayException(
      'Gemini không phản hồi sau nhiều lần thử.',
    );
  }
}
