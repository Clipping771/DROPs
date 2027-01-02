---
title: train a machine learning model on your own data and measure it honestly
words: machine learning ai model train training predict classifier regression sklearn pytorch neural fine-tune accuracy
when: \b(?:train|fine-?tune)\b[^.\n]{0,30}\b(?:model|classifier|network|ai|ml|llm|yolo)\b|\b(?:machine learning|classifier|predict(?:ion|ive)? model|neural net\w*|scikit|sklearn|pytorch)\b|\b(?:ai|ml) model\b[^.\n]{0,20}\b(?:banao|train|toiri)\b
not: \b(?:3\s?-?d model|api key)\b
---
Begin with the simplest model that could work, in one script run by uv: uv run --no-project --python 3.12 --with scikit-learn --with pandas --with joblib python train.py
Tables: HistGradientBoostingClassifier / Regressor (takes empty values). Short texts: make_pipeline(TfidfVectorizer(analyzer='char_wb', ngram_range=(2, 5)), LogisticRegression(max_iter=1000)) works for Bangla and Banglish too. Pictures: features from a ready network, then LogisticRegression; only then fine-tuning with torch (GPU here? torch.cuda.is_available()).
Split before anything is learned: train_test_split(X, y, test_size=.2, random_state=0, stratify=y); rows of the same person, shop or day stay on one side; for time, test on the newest. Scaling and encoding belong inside the pipeline.
Compare with the dumb answer (DummyClassifier(strategy='most_frequent')): a model that is not clearly better is no result. Report accuracy and f1 for each class, the confusion matrix and ten wrong examples. Few rows: cross_val_score with 5 folds, mean and spread.
Save with joblib.dump and give a predict.py that loads it and answers one new example.
Check: run predict.py in a new process on rows from the test part; the numbers in your answer are the printed ones.
