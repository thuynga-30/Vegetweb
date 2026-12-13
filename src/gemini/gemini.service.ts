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
export interface GeminiChatResult {
  reply: string;
  ingredients: any[];
  products: any[];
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
        'Chua cau hinh GEMINI_API_KEY trong file .env',
      );
    }

    this.model =
      this.configService.get<string>('GEMINI_MODEL') ||
      'gemini-3.8-flash';

    this.genAI = new GoogleGenAI({ apiKey });
  }


  async generateText(prompt: string): Promise<GeminiChatResult> {
    const maxRetries = 3;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await this.genAI.models.generateContent({
          model: this.model,
          contents: prompt,
        });

        const result = response.text;

        if (!result || !result.trim()) {
          throw new BadGatewayException(
            'Gemini không trả về nội dung.',
          );
        }

        return {
          reply: result.trim(),
          ingredients: [],
          products: [],
        };

      } catch (error: any) {
        const status = Number(
          error?.status ??
          error?.code ??
          error?.error?.code,
        );

        const errorMessage = String(error?.message ?? '');

        // Hết quota theo ngày: không retry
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
              message: 'Chatbot đã hết lượt sử dụng miễn phí hôm nay. Vui lòng thử lại sau.',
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

          if (error instanceof BadGatewayException) {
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

        await new Promise(resolve => setTimeout(resolve, delay));
      }

    }

    throw new BadGatewayException(
      'Gemini không phản hồi sau nhiều lần thử.',
    );
  }

}
