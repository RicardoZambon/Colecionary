import { Injectable, inject } from '@angular/core';

import { I18nService } from '../i18n/i18n.service';
import { PhotoError, preparePhoto } from '../utils/photo.util';

/**
 * Makes a picked photo ready to send, or says in the user's language why not.
 *
 * `ImagesApi` calls it on every upload, so no page can send an original by
 * forgetting to. A class only so that specs can replace it: jsdom has no canvas.
 */
@Injectable({ providedIn: 'root' })
export class PhotoPreparer {
  private readonly i18n = inject(I18nService);

  async prepare(file: File): Promise<File> {
    try {
      return await preparePhoto(file);
    } catch (err) {
      throw err instanceof PhotoError ? new Error(this.i18n.t(err.key)) : err;
    }
  }
}
